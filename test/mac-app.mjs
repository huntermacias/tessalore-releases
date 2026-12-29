/** Run on a Mac after "npm run install-app" and "node scripts/make-update.mjs". Prints what it finds as notices, which show on the commit. */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { homedir } from 'node:os'
import path from 'node:path'
import { signed } from '../desktop/update.mjs'
const product = JSON.parse(readFileSync(new URL('../product.json', import.meta.url), 'utf8'))
const app = `/Applications/${product.name}.app`, home = path.join(homedir(), product.home), wait = ms => new Promise(r => setTimeout(r, ms))
let bad = 0
const ok = (what, yes, more = '') => { if (!yes) bad++; console.log(`::${yes ? 'notice' : 'error'}::${yes ? 'ok' : 'FAILED'}: ${what} ${String(more).trim().replace(/\n/g, ' / ')}`) }
const until = async f => { for (let i = 0; i < 60; i++) { try { if (await f()) return true } catch { /* not yet */ } await wait(500) } return false }
const running = () => spawnSync('pgrep', ['-f', app + '/Contents/MacOS/']).status === 0

ok('is in Applications', existsSync(app))
const sealed = spawnSync('codesign', ['--verify', '--deep', '--strict', app], { encoding: 'utf8' }); ok('signature holds', sealed.status === 0, sealed.stderr)
ok('is running', await until(running))
ok('its server answers', await until(async () => (await fetch('http://localhost:4270/')).ok))
// The page writes this file, so it proves that the window drew the workspace and saved it.
ok('the window opened and made a library', await until(() => existsSync(path.join(home, 'collections.json'))), home)
const quit = spawnSync('osascript', ['-e', `tell application id "${product.id}" to quit`], { encoding: 'utf8', timeout: 20000 })
ok('quits when asked', quit.status === 0 && await until(() => !running()), quit.stderr)
execFileSync('open', [app])
ok('opens again', await until(async () => running() && (await fetch('http://localhost:4270/')).ok))

// Calendars that Google and Apple publish for everybody, at the same kind of address as somebody's own.
for (const [who, url] of [['Google', 'https://calendar.google.com/calendar/ical/en.usa%23holiday%40group.v.calendar.google.com/public/basic.ics'], ['Apple', 'webcal://calendars.icloud.com/holidays/us_en.ics']]) {
  const send = (at, method, body) => fetch('http://localhost:4270/api/calendars' + at, { method, headers: { 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) }).then(async r => ({ status: r.status, ...(await r.json().catch(() => ({}))) }))
  try { const got = await send('', 'POST', { url }), one = got.calendars?.find(c => c.id === got.added), text = one && (await send('/' + one.id, 'GET')).text; ok(`follows a calendar from ${who}`, /BEGIN:VEVENT/.test(text), one ? `${one.name}, ${text.match(/BEGIN:VEVENT/g)?.length} events` : `${got.status} ${got.error ?? ''}`); ok(`does not tell its address to the page`, !JSON.stringify(got).includes('/holiday')); if (one) await send('/' + one.id, 'DELETE') } catch (e) { ok(`follows a calendar from ${who}`, false, e.message) }
}

// The same app, made to look older and to trust a key made here, meets updates from others and then its own.
const stop = async () => { spawnSync('osascript', ['-e', `tell application id "${product.id}" to quit`], { timeout: 20000 }); return until(() => !running()) }
await stop()
const [mine, other] = [0, 0].map(() => generateKeyPairSync('ed25519')), inside = path.join(app, 'Contents/Resources/app'), update = new URL('../update/', import.meta.url)
writeFileSync(path.join(inside, 'build.json'), JSON.stringify({ version: '0.0.1', build: 1 }))
writeFileSync(path.join(inside, 'product.json'), JSON.stringify({ ...product, updateKeys: [mine.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')] }))
execFileSync('codesign', ['--force', '--deep', '--sign', '-', app])
const { signatures, ...latest } = JSON.parse(readFileSync(new URL('latest.json', update), 'utf8'))
let offer, asked = 0
const updates = http.createServer((q, r) => {
  if (q.url.endsWith('latest.json')) { asked++; return r.end(JSON.stringify(offer)) }
  try { r.end(readFileSync(new URL(path.basename(q.url), update))) } catch { r.writeHead(404).end() }
}).listen(4999, '127.0.0.1')
const versions = path.join(homedir(), 'Library/Application Support', product.data, 'versions'), got = () => (existsSync(versions) ? readdirSync(versions).filter(n => /^\d+$/.test(n)) : [])
const start = () => { asked = 0; spawn(`${app}/Contents/MacOS/${product.name}`, [], { env: { ...process.env, STET_UPDATES: 'http://127.0.0.1:4999/' }, detached: true, stdio: 'inherit' }).unref() }
for (const [what, it] of [['an unsigned update', latest], ['an update signed by somebody else', signed(latest, other.privateKey)]]) {
  offer = it
  start()
  const saw = await until(() => asked > 0)
  await wait(4000)
  ok(`refuses ${what}`, saw && !got().length, saw ? got() : 'it never looked')
  await stop()
}
offer = signed(latest, mine.privateKey)
start()
ok('installs the update signed with its key', await until(() => got().length === 1), got())
await stop()
start()
ok('starts with it and trusts it', await until(() => String(JSON.parse(readFileSync(path.join(versions, 'state.json'), 'utf8')).good) === got()[0]))
updates.close()
process.exit(bad ? 1 : 0)
