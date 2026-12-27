/**
 * Run on a Mac: node check-disk-image.mjs <the disk image> <the app it was made from>
 * Opens the app straight from the disk image, closes its window, drags it to Applications and opens it there.
 * It leaves the installed app in Applications and the disk image closed.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readlinkSync, rmSync } from 'node:fs'
import path from 'node:path'
const product = JSON.parse(readFileSync(path.join(process.argv[3], 'Contents/Resources/app/product.json'), 'utf8')), NAME = product.name + '.app', DEBUG = 9333
const disk = '/Volumes/' + product.name, inside = path.join(disk, NAME), place = '/Applications/' + NAME
const wait = ms => new Promise(r => setTimeout(r, ms)), say = (kind, text) => console.log(`::${kind}::${text.trim().replace(/\n/g, ' / ')}`)
let last = ''
/** An Intel runner takes over a minute to start an app for the first time. */
const until = async (f, seconds = 180) => { for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(500)) try { if (await f()) return true } catch (e) { last = e.message } return false }
const running = () => spawnSync('ps', ['-Axo', 'args'], { encoding: 'utf8' }).stdout.split('\n').map(l => l.match(new RegExp(`^(/.*/${NAME})/Contents/MacOS/${product.name}(?!.*server/index)`))?.[1]).filter(Boolean)
const ok = (what, yes, more = '') => { if (yes) return say('notice', `ok: ${what} ${more}`); say('error', `FAILED: ${what} ${more} | last error: ${last} | open: ${running()}`); process.exit(1) }
const run = (cmd, ...args) => { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 120000 }); ok(`${cmd} ${path.basename(args.at(-1))}`, r.status === 0, r.stderr?.slice(0, 200)) }
const open = at => spawn('open', ['-n', at, '--args', `--remote-debugging-port=${DEBUG}`], { stdio: 'ignore' }).unref()
async function inWindow(code) {
  const page = (await (await fetch(`http://127.0.0.1:${DEBUG}/json`, { signal: AbortSignal.timeout(3000) })).json()).find(t => t.type === 'page' && t.url.includes('localhost') && !t.url.includes('capture'))
  if (!page) return null
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  try {
    return await new Promise((done, fail) => {
      setTimeout(() => fail(new Error('No answer')), 5000)
      socket.onerror = fail; socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: code } }))
      socket.onmessage = e => done(JSON.parse(e.data).result?.result?.value ?? '')
    })
  } finally { socket.close() }
}
const words = () => inWindow('document.body.innerText'), shows = () => until(async () => /Today/.test(await words()))
const quit = async () => { spawnSync('osascript', ['-e', `tell application id "${product.id}" to quit`], { timeout: 20000 }); return until(() => !running().length, 60) }

if (!existsSync(disk)) run('hdiutil', 'attach', '-quiet', '-nobrowse', process.argv[2])
ok('it holds the app and a link to Applications', existsSync(inside) && readlinkSync(path.join(disk, 'Applications')) === '/Applications')
run('codesign', '--verify', '--deep', '--strict', inside)
rmSync(place, { recursive: true, force: true })

const start = Date.now()
open(inside)
ok('opened straight from the disk image, it shows the workspace', await shows(), `after ${Math.round((Date.now() - start) / 1000)} s`)
await inWindow('window.close()').catch(() => {})
ok('its window closes', await until(async () => await words() === null, 30))
run('ditto', inside, place)
open(place)
ok('installed while that copy is still open, it shows the workspace', await shows())
ok('only one copy is open', await until(() => running().length === 1, 30), running())
ok('it quits', await quit())
// Only once nothing runs from it: a Mac froze when a disk was taken away from under an app.
run('hdiutil', 'detach', disk)
run('codesign', '--verify', '--deep', '--strict', place)
open(place)
ok('with the disk image gone, the installed copy shows the workspace', await shows())
ok('it runs from Applications', running().join() === place, running())
ok('it quits after that', await quit())
process.exit(0)
