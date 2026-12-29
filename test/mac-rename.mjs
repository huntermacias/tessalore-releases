/**
 * Run on a Mac that has the app installed under an earlier name, with a newer update in update/:
 *   node test/mac-rename.mjs Tessera
 * Follows what happens to somebody who only ever clicks "Restart" and then agrees to the new name.
 *
 * An app that checks signatures has to trust a key made here before it is installed:
 *   node test/mac-rename.mjs --trust <its source folder>
 */
import { spawn, spawnSync } from 'node:child_process'
import { createPrivateKey, generateKeyPairSync } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { signed } from '../desktop/update.mjs'
const root = new URL('..', import.meta.url), product = JSON.parse(readFileSync(new URL('product.json', root), 'utf8')), KEY = path.join(tmpdir(), 'rename-test-key.pem')
if (process.argv[2] === '--trust') {
  const at = path.join(process.argv[3], 'product.json'), { publicKey, privateKey } = generateKeyPairSync('ed25519')
  writeFileSync(KEY, privateKey.export({ format: 'pem', type: 'pkcs8' }))
  writeFileSync(at, JSON.stringify({ ...JSON.parse(readFileSync(at, 'utf8')), updateKeys: [publicKey.export({ format: 'der', type: 'spki' }).toString('base64')] }, null, 2))
  process.exit(0)
}
const was = product.formerApps.find(a => a.name === process.argv[2])
if (!was) throw new Error(`Say which name it had: ${product.formerApps.map(a => a.name).join(' or ')}`)
const before = `/Applications/${was.name}.app`, after = `/Applications/${product.name}.app`, home = path.join(homedir(), was.name), wait = ms => new Promise(r => setTimeout(r, ms))
const versions = path.join(homedir(), 'Library/Application Support', product.data, 'versions')
let bad = 0
const ok = (what, yes, more = '') => { if (!yes) bad++; console.log(`::${yes ? 'notice' : 'error'}::${yes ? 'ok' : 'FAILED'}: ${what} ${String(more).trim().replace(/\n/g, ' / ')}`) }
const until = async f => { for (let i = 0; i < 90; i++) { try { if (await f()) return true } catch { /* not yet */ } await wait(500) } return false }
const running = app => spawnSync('pgrep', ['-f', app + '/Contents/MacOS/']).status === 0
const quit = async (id, app) => { spawnSync('osascript', ['-e', `tell application id "${id}" to quit`], { timeout: 20000 }); return until(() => !running(app)) }
const start = env => spawn(`${before}/Contents/MacOS/${was.name}`, [], { env: { ...process.env, ...env }, detached: true, stdio: 'inherit' }).unref()

const updates = http.createServer((q, r) => { try { r.end(readFileSync(new URL('update/' + path.basename(q.url), root))) } catch { r.writeHead(404).end() } }).listen(4999, '127.0.0.1')
ok('the earlier app is open', await until(() => running(before) && existsSync(path.join(home, 'collections.json'))))
await quit(was.id, before)
writeFileSync(path.join(home, 'kept.md'), '---\ntitle: Kept through the new name\ncollection: Handbook\n---\nStill here.\n')
const files = readdirSync(home).length
// While it was open it may have fetched what is published. This is about the update made here.
rmSync(versions, { recursive: true, force: true })
const latest = new URL('update/latest.json', root), offer = JSON.parse(readFileSync(latest, 'utf8')), { build } = offer
if (existsSync(KEY)) writeFileSync(latest, JSON.stringify(signed(offer, createPrivateKey(readFileSync(KEY)))))

start({ STET_UPDATES: 'http://127.0.0.1:4999/' })
ok('it fetches the update', await until(() => existsSync(path.join(versions, String(build)))))
await quit(was.id, before)
start({ STET_UPDATES: 'http://127.0.0.1:4999/', STET_RENAME: 'yes' })
ok('the renamed app takes its place', await until(() => existsSync(after) && running(after) && !running(before)))
ok('it opens a window and answers', await until(async () => (await fetch('http://localhost:4270/')).ok))
ok('the old app is in the Trash', await until(() => !existsSync(before)))
const sealed = spawnSync('codesign', ['--verify', '--deep', '--strict', after], { encoding: 'utf8' }); ok('signature holds', sealed.status === 0, sealed.stderr)
const id = spawnSync('defaults', ['read', after + '/Contents/Info', 'CFBundleIdentifier'], { encoding: 'utf8' }).stdout.trim(); ok('it has its own identifier', id === product.id, id)
const library = await (await fetch('http://localhost:4270/api/library')).json()
ok('the documents are the same ones', library.pages.some(p => p.title === 'Kept through the new name') && readdirSync(home).length >= files, `${library.pages.length} documents`)
ok('it quits when asked', await quit(product.id, after))
spawnSync('open', [after])
ok('it opens again', await until(async () => running(after) && (await fetch('http://localhost:4270/')).ok))
updates.close()
process.exit(bad ? 1 : 0)
