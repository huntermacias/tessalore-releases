/**
 * Run on a Mac: node test/mac-files.mjs <the app>
 * What the app does with files through the rest of the Mac: Finder's picture of one, Quick Look, opening it in
 * its own app, and never starting one that could be a program.
 */
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
const product = JSON.parse(readFileSync(new URL('../product.json', import.meta.url), 'utf8')), DEBUG = 9333, app = path.resolve(process.argv[2]), library = path.join(homedir(), product.home), assets = path.join(library, 'assets'), ran = path.join(homedir(), 'it-ran')
const wait = ms => new Promise(r => setTimeout(r, ms)), until = async f => { for (const end = Date.now() + 30000; Date.now() < end; await wait(500)) try { if (await f()) return true } catch { /* not yet */ } return false }
let bad = 0
const ok = (what, yes, more = '') => { if (!yes) bad++; console.log(`::${yes ? 'notice' : 'error'}::${yes ? 'ok' : 'FAILED'}: ${what} ${String(more).slice(0, 200)}`) }
const quit = () => spawnSync('osascript', ['-e', `tell application id "${product.id}" to quit`], { timeout: 20000 })
const giveUp = setTimeout(() => { ok('it finishes in time', false); process.exit(1) }, 4 * 60000)

async function inWindow(code) {
  const page = (await (await fetch(`http://127.0.0.1:${DEBUG}/json`, { signal: AbortSignal.timeout(3000) })).json()).find(t => t.type === 'page' && t.url.includes('localhost') && !t.url.includes('capture'))
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  try {
    return await new Promise((done, fail) => {
      setTimeout(() => fail(new Error('No answer')), 20000)
      socket.onerror = () => fail(new Error('No connection')); socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: code, awaitPromise: true, returnByValue: true } }))
      socket.onmessage = e => done(JSON.parse(e.data).result?.result?.value)
    })
  } finally { socket.close() }
}
const file = (what, name) => inWindow(`stetDesktop.file(${JSON.stringify(what)}, 'home', ${JSON.stringify(name)}, 'A name')`).catch(e => e.message)

/** One empty page is enough for Finder to draw. */
const pdf = '%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 400]>>endobj\ntrailer<</Root 1 0 R>>\n'
rmSync(ran, { force: true })
spawn('open', ['-n', app, '--args', `--remote-debugging-port=${DEBUG}`], { stdio: 'ignore' }).unref()
ok('the app opens', await until(async () => /Today/.test(await inWindow('document.body.innerText'))))
mkdirSync(assets, { recursive: true })
writeFileSync(path.join(assets, 'page.pdf'), pdf); writeFileSync(path.join(assets, 'words.txt'), 'Some words')
for (const n of ['program.command', 'program']) { writeFileSync(path.join(assets, n), `#!/bin/sh\ntouch "${ran}"\n`); chmodSync(path.join(assets, n), 0o755) }

const drawn = await file('picture', 'page.pdf')
ok("Finder's picture of a PDF", String(drawn).startsWith('data:image/png'), String(drawn).slice(0, 60))
const look = await file('look', 'page.pdf'); await wait(2000)
ok('Quick Look, and the app is still there', look === 'looking' && /Today/.test(await inWindow('document.body.innerText').catch(() => '')), look)
const opened = await file('open', 'words.txt')
ok('text opens in its own app', opened === 'opened' && await until(() => spawnSync('pgrep', ['-x', 'TextEdit']).status === 0), opened)
for (const n of ['program.command', 'program']) { const did = await file('open', n); await wait(2500); ok(`${n} is shown in Finder and not started`, did === 'shown' && !existsSync(ran), did) }
ok('a path outside the library is refused', await file('open', '../collections.json') === null)
quit(); clearTimeout(giveUp)
process.exit(bad ? 1 : 0)
