/**
 * Run on a Mac: node check-download.mjs <zip of the app> <the app>
 * Opens the app from where somebody may have it after downloading it, and also while another copy is open.
 * No copy may be left with a window that has nothing to show.
 *
 * Only a person can allow an app in Privacy & Security. A Mac then runs it from a read-only place, so here
 * it runs from a read-only disk instead. Never eject that disk while the app is open: it freezes the Mac.
 */
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
const PARTS = ['desktop', 'server', 'dist', 'product.json', 'build.json']
const product = JSON.parse(readFileSync(path.join(process.argv[3], 'Contents/Resources/app/product.json'), 'utf8')), NAME = product.name + '.app', DEBUG = 9333
const downloads = path.join(homedir(), 'Downloads'), got = path.join(downloads, NAME), place = '/Applications/' + NAME, versions = path.join(homedir(), 'Library/Application Support', product.data, 'versions')
// The first start from a new disk can take minutes on an Intel Mac, which checks the whole app first.
const wait = ms => new Promise(r => setTimeout(r, ms)), until = async (f, seconds = 180) => { for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(500)) try { if (await f()) return true } catch (e) { last = e.message } return false }
const say = (kind, text) => console.log(`::${kind}::${text.trim().replace(/\n/g, ' / ')}`)
let last = '', step = 'start'
/** Each check needs the one before it, so the first that fails ends the run. */
const ok = (what, yes, more = '') => { step = 'after: ' + what; if (yes) return say('notice', `ok: ${what} ${more}`); say('error', `FAILED: ${what} ${more} | last error: ${last} | open: ${running()}`); process.exit(1) }
/** Runs a command that must not be able to hold up the rest. */
const run = (cmd, ...args) => { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 60000 }); if (r.status !== 0) { say('error', `FAILED: ${cmd} ${args.join(' ')} ${r.error?.message ?? ''} ${r.stderr}`); process.exit(1) } }
setTimeout(() => { say('error', `FAILED: took too long, ${step} | last error: ${last} | open: ${running()}`); process.exit(1) }, 20 * 60000).unref()

/** Where the open copies run from. */
const running = () => spawnSync('ps', ['-Axo', 'args'], { encoding: 'utf8', timeout: 10000 }).stdout.split('\n').map(l => l.match(new RegExp(`^(/.*/${NAME})/Contents/MacOS/${product.name}(?!.*server/index)`))?.[1]).filter(Boolean)
const quit = async () => { spawnSync('osascript', ['-e', `tell application id "${product.id}" to quit`], { timeout: 20000 }); return until(() => !running().length) }
/** Unpacks the zip into Downloads. */
function download() {
  rmSync(got, { recursive: true, force: true }); mkdirSync(downloads, { recursive: true })
  run('ditto', '-x', '-k', process.argv[2], downloads)
  run('xattr', '-cr', got)
}
const open = at => { spawn('open', ['-n', at, '--args', `--remote-debugging-port=${DEBUG}`], { stdio: 'ignore' }).unref() }
/** Runs something in the main window. */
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
const words = () => inWindow('document.body.innerText'), shows = async seconds => {
  const start = Date.now(), yes = await until(async () => /Today/.test(await words()), seconds), took = `after ${Math.round((Date.now() - start) / 1000)} s`
  if (!yes) console.log(spawnSync('sh', ['-c', `for p in $(pgrep -x ${product.name}); do ps -o pid,stat,time,etime,command -p $p; sample $p 2 -mayDie > /tmp/sample.txt; head -60 /tmp/sample.txt; echo "alert on screen: $(grep -c 'NSAlert\\|runModal' /tmp/sample.txt)"; done; screencapture -x /tmp/stuck.png && sips -s format jpeg -s formatOptions 60 -Z 1100 /tmp/stuck.png --out /tmp/stuck.jpg > /dev/null; echo STUCK-START; base64 -i /tmp/stuck.jpg | fold -w 4000; echo STUCK-END; ps -Aro pid,%cpu,time,comm | head -8`], { encoding: 'utf8', timeout: 90000, maxBuffer: 2e7 }).stdout)
  return [yes, took]
}
const shut = async () => { await inWindow('window.close()').catch(() => {}); return until(async () => await words() === null) }

download()
const image = path.join(tmpdir(), 'download.dmg'), disk = path.join(tmpdir(), 'read-only')
run('hdiutil', 'create', '-quiet', '-ov', '-srcfolder', got, '-volname', 'Download', '-format', 'UDRO', image); mkdirSync(disk, { recursive: true })
run('hdiutil', 'attach', '-quiet', '-nobrowse', '-readonly', '-mountpoint', disk, image)
open(path.join(disk, NAME))
ok('from a read-only place it shows the workspace', ...await shows(480))
ok('it makes a library', await until(() => existsSync(path.join(homedir(), product.home, 'collections.json'))), running())
ok('its window closes', await shut())
open(got)
ok('a second copy brings the first one back', ...await shows())
ok('only one of them is open', await until(() => running().length === 1), running())
ok('it quits when asked', await quit())
// The Mac may still be reading the disk for a moment after the app has quit.
ok('its disk can be put away', await until(() => spawnSync('hdiutil', ['detach', '-quiet', disk], { timeout: 30000 }).status === 0))

open(got)
ok('it opens from Downloads', ...await shows())
ok('its window closes and the app stays open', await shut() && running().length === 1)
rmSync(place, { recursive: true, force: true }); renameSync(got, place)
open(place)
ok('moved to Applications while open, it shows the workspace', ...await shows())
ok('it runs from Applications', await until(() => running().length === 1 && running()[0] === place), running())
await quit()

// An app that updated itself runs from a folder of its own. The download holds the same version.
const inside = path.join(place, 'Contents/Resources/app'), { build } = JSON.parse(readFileSync(path.join(inside, 'build.json'), 'utf8')), newer = path.join(versions, String(build))
for (const part of PARTS) cpSync(path.join(inside, part), path.join(newer, part), { recursive: true })
writeFileSync(path.join(inside, 'build.json'), JSON.stringify({ version: '0.0.1', build: 1 }))
run('xattr', '-cr', place); run('codesign', '--force', '--deep', '--sign', '-', place)
open(place)
ok('an updated app opens', ...await shows())
ok('its window closes', await shut())
download()
open(got)
ok('with the download opened beside it, it shows the workspace', ...await shows())
ok('its version is still there', existsSync(path.join(newer, 'dist/index.html')))
ok('only one of the two is open', await until(() => running().length === 1), running())
ok('it quits after that', await quit())
open(got)
ok('the download opens by itself', ...await shows())
await quit()
process.exit(0)
