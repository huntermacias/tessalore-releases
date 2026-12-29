/**
 * Goes through the app the way somebody would, in a browser that is really installed:
 *   node test/browsers.mjs safari|firefox|webkit
 * With WEB=1 it goes through the version for the website instead, from dist-web/ (npm run build:web), which has no server.
 * It speaks WebDriver directly, so there is nothing to install besides the browser and its driver.
 */
import { spawn } from 'node:child_process'
import { crc32, deflateRawSync } from 'node:zlib'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'

const which = process.argv[2], mac = process.platform === 'darwin', dir = mkdtempSync(path.join(tmpdir(), 'browsers-')), out = process.env.OUT
const DRIVER = { safari: ['safaridriver', ['-p', '4811'], { browserName: 'safari' }], firefox: [process.env.GECKODRIVER || 'geckodriver', ['--port', '4811'], { browserName: 'firefox', 'moz:firefoxOptions': { args: ['-headless'], ...(process.env.FIREFOX && { binary: process.env.FIREFOX }) } }], webkit: ['WebKitWebDriver', ['--port=4811'], { 'webkitgtk:browserOptions': { binary: process.env.MINIBROWSER, args: ['--automation'] } }] }[which]
if (!DRIVER) throw new Error('Name a browser: safari, firefox or webkit')
const wait = ms => new Promise(r => setTimeout(r, ms)), kids = []
const run = (cmd, args, env) => { const k = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: 'ignore' }); k.on('error', e => { console.log('::error::' + e.message); kids.forEach(k => k.kill()); process.exit(1) }); kids.push(k); return k }
let at = '', bad = 0, n = 0
async function ask(method, to, body) {
  // A driver that no longer answers is a step that failed, and not a job that never ends.
  const r = await fetch('http://127.0.0.1:4811' + at + to, { method, signal: AbortSignal.timeout(45_000), ...(body && { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) }), d = await r.json()
  if (d.value?.error) throw new Error(`${d.value.error}: ${d.value.message.split('\n')[0]}`)
  return d.value
}
const js = (script, ...args) => ask('POST', '/execute/sync', { script, args })
// GitHub shows ten notes of a kind, so what passed goes into one.
const fine = [], say = (good, text) => { if (good) { fine.push(text); console.log('ok   ' + text) } else { bad++; console.log(`::error::${which} FAILED: ${text}`) } }
const until = async (name, f, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await f(); if (v) return v } catch (e) { v = e.message } await wait(120) } throw new Error(`${name} did not happen${typeof v === 'string' ? ` (${v})` : ''}`) }
/** The first one on screen whose text or label matches. */
const FIND = `const [css, text] = arguments, r = text && new RegExp(text); return [...document.querySelectorAll(css)].find(e => { const b = e.getBoundingClientRect(); return b.width && b.height && !e.closest('[inert], .slot.off') && (!r || r.test(e.innerText || '') || r.test(e.getAttribute('aria-label') || '')) }) || null`
const find = (css, text) => until(`Finding ${css}${text ? ` with ${text}` : ''}`, () => js(FIND, css, text ?? null))
const ID = 'element-6066-11e4-a52e-4f735466cecf'
const where = async el => js('const b = arguments[0].getBoundingClientRect(); if (b.top < 0 || b.bottom > innerHeight) arguments[0].scrollIntoView({ block: "center" }); else arguments[0].scrollIntoView({ block: "nearest", inline: "nearest" }); const c = arguments[0].getBoundingClientRect(); return [Math.round(c.left + Math.min(c.width / 2, 60)), Math.round(c.top + Math.min(c.height / 2, 14))]', el)
const mouse = actions => ask('POST', '/actions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }] })
const move = (x, y, duration = 60) => ({ type: 'pointerMove', x, y, duration, origin: 'viewport' }), down = { type: 'pointerDown', button: 0 }, up = { type: 'pointerUp', button: 0 }
const click = async (css, text) => { const [x, y] = await where(await find(css, text)); await mouse([move(x, y), down, { type: 'pause', duration: 40 }, up]); await wait(150) }
const hover = async (css, text) => { const [x, y] = await where(await find(css, text)); await mouse([move(Math.max(1, x - 30), Math.max(1, y - 40)), move(x, y), move(x + 1, y)]); await wait(200) }
const KEY = { Enter: '\uE007', Escape: '\uE00C', Down: '\uE015', Left: '\uE012', Back: '\uE003', Tab: '\uE004', End: '\uE010', Alt: '\uE00A', Mod: mac ? '\uE03D' : '\uE009', Shift: '\uE008' }
const keys = async (...ks) => { const held = ks.slice(0, -1), last = ks.at(-1), v = k => KEY[k] ?? k; await ask('POST', '/actions', { actions: [{ type: 'key', id: 'keys', actions: [...held.map(k => ({ type: 'keyDown', value: v(k) })), { type: 'keyDown', value: v(last) }, { type: 'keyUp', value: v(last) }, ...held.reverse().map(k => ({ type: 'keyUp', value: v(k) }))] }] }); await wait(80) }
const type = async text => { await ask('POST', '/actions', { actions: [{ type: 'key', id: 'keys', actions: [...text].flatMap(c => [{ type: 'keyDown', value: c }, { type: 'keyUp', value: c }]) }] }); await wait(120) }
const shot = async name => { if (!out) return; mkdirSync(out, { recursive: true }); writeFileSync(path.join(out, `${which}-${String(++n).padStart(2, '0')}-${name}.png`), Buffer.from(await ask('GET', '/screenshot'), 'base64')) }
// Safari adds a "Script error." without a file or a line when a real Escape closes the search. The same Escape sent by the page,
// through the same code of the app, does not, so the script is not the app's. Everything else in the list still counts.
const wrong = report => { const [, list] = report.split('Errors in this window:'); return !!list && list.split('\n').some(l => l.trim() && !(which === 'safari' && l.trim() === 'Script error.')) }
const step = async (name, f) => { try { const v = await f(); say(true, name + (typeof v === 'string' ? `, ${v}` : '')) } catch (e) { say(false, `${name}. ${e.message}`) } await shot(name.replace(/\W+/g, '-').toLowerCase().slice(0, 40)).catch(() => {}) }
const text = css => js(`return document.querySelector(arguments[0])?.innerText ?? ''`, css), page = () => text('.slot:not(.off) .ProseMirror')
const go = async id => { await js('location.hash = arguments[0]', '#/d/' + id); await find('.slot:not(.off) .ProseMirror'); await wait(500) }

/** A zip with its contents compressed, as Notion makes them. */
function zip(files) {
  const parts = [], list = []
  let at = 0
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content), packed = deflateRawSync(data), n = Buffer.from(name), same = Buffer.alloc(26)
    same.writeUInt16LE(20, 0); same.writeUInt16LE(0x800, 2); same.writeUInt16LE(8, 4); same.writeUInt32LE(crc32(data), 10); same.writeUInt32LE(packed.length, 14); same.writeUInt32LE(data.length, 18); same.writeUInt16LE(n.length, 22)
    const tail = Buffer.alloc(14); tail.writeUInt32LE(at, 10)
    parts.push(Buffer.from('PK\x03\x04'), same, n, packed); list.push(Buffer.from('PK\x01\x02\x14\x00'), same, tail, n)
    at += 30 + n.length + packed.length
  }
  const middle = Buffer.concat(list), end = Buffer.alloc(18)
  end.writeUInt16LE(list.length / 4, 4); end.writeUInt16LE(list.length / 4, 6); end.writeUInt32LE(middle.length, 8); end.writeUInt32LE(at, 12)
  return Buffer.concat([...parts, middle, Buffer.from('PK\x05\x06'), end])
}
/** The id of an imported document. In the web version it has a few letters of its own at the end. */
const called = async name => (!web ? name : until(name + ' in the library', () => ask('POST', '/execute/async', { script: `const [name, done] = arguments, r = indexedDB.open('tessera'); r.onsuccess = () => { const q = r.result.transaction('docs').objectStore('docs').getAllKeys(); q.onsuccess = () => { r.result.close(); done(q.result.map(k => k[1]).find(id => id.replace(/-[a-z0-9]{5}$/, '') === name)) } }`, args: [name] })))
/** Chooses files in the import dialog. */
const choose = files => js(`const d = new DataTransfer(); for (const [n, b] of arguments[0]) d.items.add(new File([Uint8Array.from(atob(b), c => c.charCodeAt(0))], n)); const i = document.querySelector('.bring input[multiple]'); i.files = d.files; i.dispatchEvent(new Event('change', { bubbles: true }))`, Object.entries(files).map(([n, d]) => [n, Buffer.from(d).toString('base64')]))

const web = !!process.env.WEB, URL = 'http://localhost:4810' + (web ? '/try/' : '')
let site // the website, which one step takes away
if (web) site = http.createServer((q, r) => { const to = q.url.split('?')[0]; try { const f = readFileSync(path.join(import.meta.dirname, '../dist-web', to.replace(/^\/try\//, '').replace(/\.\./g, '') || 'index.html')); r.writeHead(200, { 'content-type': { js: 'text/javascript', css: 'text/css', woff2: 'font/woff2' }[to.split('.').pop()] ?? 'text/html' }); r.end(f) } catch { r.writeHead(404); r.end() } }).listen(4810)
else run('node', ['server/index.mjs'], { PORT: '4810', STET_LIBRARY: path.join(dir, 'library'), STET_PRIVATE: path.join(dir, 'private') })
run(DRIVER[0], DRIVER[1])
try {
  await until('The server starting', () => fetch(URL).then(r => r.ok))
  const s = await until('The browser starting', () => ask('POST', '/session', { capabilities: { alwaysMatch: DRIVER[2] } }), 60000)
  at = '/session/' + s.sessionId
  await ask('POST', '/window/rect', { width: 1440, height: 900 }).catch(() => {})
  await ask('POST', '/url', { url: URL })
  await step('opens with a welcome', async () => { await find('.welcome'); await wait(900); return `${s.capabilities.browserName} ${s.capabilities.browserVersion}` })
  await step('starts the tour with What if', async () => { await click('.begin button', 'Look around'); await find('.whatif .pull') })
  await step('pulling a number works out the page again', async () => { await find('.whatif .pull'); await wait(600); /* it slides in */ const [x, y] = await where(await find('.whatif .pull')); await mouse([move(x, y), down, move(x + 25, y, 120), move(x + 55, y, 120), up]); await until('The new value', async () => /things? would change/.test(await text('.whatif header'))); await until('A tick', () => js(`return !!document.querySelector('.tour .done')`)) })
  await step('a chart is drawn', () => find('.slot:not(.off) .ProseMirror svg[role=img], .slot:not(.off) .chart svg'))
  await step('traces a value', async () => { await click('.tour button', 'See where'); await hover('.slot:not(.off) .calc', ''); await click('.hover button', 'Trace'); await until('Lines between the steps', () => js(`return document.querySelectorAll('.tracing path').length > 3`)); await keys('Escape') })
  await step('changing linked code flags the sentence', async () => { await click('.tour button', 'Change the code'); await click('.source .try'); await js('arguments[0].select()', await find('.source .try')); await type('const keepFor = 24 * time.Hour'); await keys('Enter'); await until('The flag', () => js(`return [...document.querySelectorAll('.slot:not(.off) .fact.drifted')].some(e => /48 hours/.test(e.textContent))`)) })
  await step('the link dialog shows code', async () => { await click('.statement h4 button', 'Link to code'); await find('.linking .lines [role=option]'); await keys('Escape') })
  await step('writing, with Markdown and undo', async () => {
    await js('document.activeElement?.blur()'); await keys('c'); await find('.slot:not(.off) .title'); await wait(300); await type('Written in a real browser'); await keys('Enter')
    await type('## A heading'); await keys('Enter'); await type('- one'); await keys('Enter'); await type('two **bold** words'); await wait(200)
    if (!await js(`const e = document.querySelector('.slot:not(.off) .ProseMirror'); return !!e.querySelector('h2') && e.querySelectorAll('li').length === 2 && !!e.querySelector('strong')`)) throw new Error('Got ' + await js(`return document.querySelector('.slot:not(.off) .ProseMirror').innerHTML.slice(0, 300)`))
    await keys('Mod', 'z'); await wait(200); const after = await page(); await keys('Mod', 'Shift', 'z'); if (!after.includes('one')) throw new Error('Undo took too much') })
  await step('the block menu', async () => { await keys('Enter'); await keys('Enter'); await type('/table'); await find('.suggest .mi'); await keys('Enter'); await until('A table', () => js(`return !!document.querySelector('.slot:not(.off) .ProseMirror table')`)) })
  await step('files dropped on a document', async () => {
    await js(`const el = document.querySelector('.slot:not(.off) .ProseMirror'), b = el.getBoundingClientRect(), d = new DataTransfer(); d.items.add(new File(['Site,MW\\nEast,4'], 'Fleet.csv')); d.items.add(new File([new Uint8Array([0, 1, 2, 255])], 'odd.qqz')); const o = { bubbles: true, cancelable: true, dataTransfer: d, clientX: b.left + 60, clientY: b.bottom - 8 }; el.dispatchEvent(new DragEvent('dragover', o)); el.dispatchEvent(new DragEvent('drop', o))`)
    await until('Two files', () => js(`return document.querySelectorAll('.slot:not(.off) .att').length === 2`)); await click('.slot:not(.off) .attname', 'Fleet'); await until('The table', async () => /East/.test(await text('.looking'))); await keys('Escape'); await until('The view closing', () => js(`return !document.querySelector('.looking')`)) })
  await step('choosing words shows the formatting bar', async () => { await js(`document.querySelector('.slot:not(.off) .ProseMirror').focus(); const p = document.querySelector('.slot:not(.off) .ProseMirror h2').firstChild, r = document.createRange(); r.selectNodeContents(p); const s = getSelection(); s.removeAllRanges(); s.addRange(r)`); await find('.toolbar') })
  await step('it is saved, and still there after a reload', async () => { await wait(1500); await ask('POST', '/refresh', {}); await until('The words', async () => /A heading/.test(await page())); await until('The files', async () => /Table/.test(await text('.slot:not(.off) .attname'))) })
  await step('the command bar finds a document', async () => { await js('document.activeElement?.blur()'); await keys('Mod', 'k'); await find('.palette input'); await type('setpoint'); await wait(300); await keys('Enter'); await until('The document', async () => /uplink/.test(await page())) })
  await step('every tab at once', async () => { await js('document.activeElement?.blur()'); await keys('o'); await find('.overview'); await wait(500); await keys('Escape'); await until('The grid closing', () => js(`return !document.querySelector('.overview')`)) })
  await step('rewinding a document', async () => { await js('document.activeElement?.blur()'); await keys('h'); await find('.version input'); await keys('Left'); await wait(600); await keys('Escape') })
  await step('the atlas finds, lays out and walks', async () => {
    await js('document.activeElement?.blur(); location.hash = "#/atlas"'); await click('.ahead input'); await type('Setpoint fallback'); await keys('Enter'); await find('.apanel h2', 'Setpoint fallback'); await wait(700)
    const drawn = await js(`const c = document.querySelector('.atlas canvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, s = new Set(); for (let i = 0; i < d.length; i += 404) s.add(d[i] + ',' + d[i + 1] + ',' + d[i + 2]); return s.size`)
    if (drawn < 12) throw new Error(`Only ${drawn} colors on the map`)
    await click('.apanel button', 'Around it'); await find('.asteps'); await wait(700); await shot('atlas-around'); await keys('Escape'); await until('The whole map', () => js(`return !document.querySelector('.asteps')`))
    await js(`document.querySelector('.atlas .canvas').focus()`); await keys('Left'); await until('Another document', () => js(`return !/^Setpoint fallback/.test(document.querySelector('.apanel h2')?.innerText ?? 'Setpoint fallback')`)); await keys('Escape'); await until('No panel', () => js(`return !document.querySelector('.apanel')`))
  })
  for (const [view, css] of [['atlas', '.atlas'], ['tasks', 'main [data-row]'], ['library', 'main [data-row]'], ['review', '.detail'], ['today', '.slot:not(.off) .ProseMirror']]) await step(`shows ${view}`, async () => { await js('location.hash = arguments[0]', '#/' + view); await find(css); await wait(400) })
  await step('the calendar: something new, moved with the keyboard', async () => {
    await js('location.hash = arguments[0]', '#/calendar'); await click('.calbar [role=radio]', 'Week'); await click('.calbar .btn.main', 'Add'); await find('.adding input')
    await type('Swimming today 11am'); await keys('Enter'); await find('.ev', 'Swimming')
    await js('arguments[0].focus()', await find('.ev', 'Swimming')); await keys('Alt', 'Down'); await until('A quarter of an hour later', () => js(`return [...document.querySelectorAll('.ev')].some(e => /Swimming.*11.15/.test(e.ariaLabel ?? e.getAttribute('aria-label')))`))
  })
  await step('a to-do that repeats comes back, and what was done of it is not shown to others', async () => {
    await js('location.hash = arguments[0]', '#/tasks'); await click('main input', ''); await type('Water the plants today every day'); await keys('Enter'); await click('main [role=checkbox][aria-label*="Water"]')
    await until('Tomorrow', () => js(`return [...document.querySelectorAll('main [data-row]')].some(e => /Water the plants/.test(e.innerText) && /Tomorrow/.test(e.innerText))`)); await wait(1200)
    // The browser version has no server to ask. There, the step only checks the shared page.
    const id = web ? await js(`const d = new Date(), two = n => String(n).padStart(2, '0'); return 'day-' + d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate())`) : await js(`return fetch('/api/library').then(r => r.json()).then(d => d.pages.find(p => p.props?.['~done'])?.id)`)
    if (!id) throw new Error('It is not kept')
    await go(id); await click('.slot:not(.off) button[aria-label="Document options"]'); await click('[role=menuitem]', 'Share'); await until('The shared page', () => js(`return (document.querySelector('.shareview iframe')?.srcdoc ?? '').includes('Water the plants')`))
    if (await js(`return /~done|T\\d\\d:\\d\\d:\\d\\d/.test(document.querySelector('.shareview iframe').srcdoc)`)) throw new Error('The shared page says when it was done')
    await keys('Escape')
  })
  await step('a reminder looks right and goes away', async () => { if (which === 'safari') await click('.sidebar footer button', '^Settings$'); else await keys('Mod', ','); await click('.settings button', 'Try it'); await click('.remind [aria-label=Dismiss]'); await until('It going', () => js(`return !document.querySelector('.remind')`)); await keys('Escape') })
  await step('a canvas', async () => { await js('location.hash = arguments[0]', '#/d/when-a-site-goes-quiet'); await find('.canvas .cn'); await wait(400) })
  await step('a dashboard', async () => { await js('location.hash = arguments[0]', '#/d/fleet-at-a-glance'); await find('.tile'); await wait(1200) })
  await step('a map, with or without a network', async () => {
    await js('location.hash = arguments[0]', '#/c/product'); await click('.seg button', '^Map$'); await click('.nofield button', '^Add one$'); await click('.placerow button', ''); await find('.placing')
    // Whether it can draw is known only once the map has been fetched.
    await until('A map, or word that there is none', () => js(`return !!document.querySelector('.nomap, .mapbox canvas')`), 20000)
    if (await js(`return !!document.querySelector('.nomap')`)) return 'only the list, because this browser cannot draw maps here'
    await find('.mapbox canvas'); await wait(800); const [x, y] = await js(`const b = document.querySelector('.mapside').getBoundingClientRect(); return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]`)
    await mouse([move(x, y), down, { type: 'pause', duration: 40 }, up]); await until('A pin and its card', () => js(`return !!document.querySelector('.pin.on') && !!document.querySelector('.placecard')`)) })
  await step('presenting', async () => { await go('what-is-on-a-site'); await js('document.activeElement?.blur()'); await keys('p'); await find('.present'); await wait(500); await keys('Escape'); await until('The end of it', () => js(`return !document.querySelector('.present')`)); await wait(400) })
  await step('importing a Notion export, then one more note', async () => {
    const id = n => String(n).repeat(32), plan = `Trip plan ${id(1)}`, stops = `Stops ${id(2)}`
    const inner = zip({ [`${plan}.md`]: `# Trip plan\n\nStart with [Lisbon](${encodeURIComponent(plan)}/${encodeURIComponent(stops)}/Lisbon%20${id(3)}.md) and [the rules](https://www.notion.so/Rules-${id(4)}).\n`, [`${plan}/${stops}.csv`]: 'Name,Tags,Nights\nLisbon,"Sea, Food",3\nPorto,Food,2\n', [`${plan}/${stops}/Lisbon ${id(3)}.md`]: '# Lisbon\n\nTags: Sea, Food\nNights: 3\n\nBy the river.\n', [`${plan}/${stops}/Porto ${id(5)}.md`]: '# Porto\n\nTags: Food\nNights: 2\n' })
    await js('document.activeElement?.blur()'); await keys('Mod', 'k'); await find('.palette input'); await type('import notes'); await wait(300); await keys('Enter'); await find('.bring')
    await choose({ 'Export-one.zip': zip({ 'ExportBlock-1111-Part-1.zip': inner }) }); await until('The preview', async () => /Trip plan/.test(await text('.bring')))
    await choose({ 'Packing list.md': '# Packing list\n\nA coat.' }); await until('Both in one preview', async () => { const t = await text('.bring'); return /Trip plan/.test(t) && /Packing list/.test(t) })
    await click('.bring button', '^Import$'); await until('The import finishing', () => js(`return !document.querySelector('.bring')`)); await go(await called('trip-plan'))
    await until('The words', async () => /Start with/.test(await page())); const links = await js(`return document.querySelectorAll('.slot:not(.off) .ProseMirror a, .slot:not(.off) .ProseMirror [data-page], .slot:not(.off) .ProseMirror .link').length`)
    await go(await called('lisbon')); await until('The page of a row', async () => /By the river/.test(await page())); const fields = await text('.slot:not(.off)'); if (!/Sea/.test(fields) || !/Nights/.test(fields)) throw new Error('No fields: ' + fields.slice(0, 200)); return `${links} links` })
  await step('a trip from a template, added beside the rest and taken back', async () => {
    await js('document.activeElement?.blur()'); await keys('Mod', 'k'); await find('.palette input'); await type('template for a trip'); await wait(300); await keys('Enter'); await find('.starting [name=where]'); await wait(200)
    await type('Oslo'); await until('A preview with the name in it', async () => /Oslo/.test(await text('.beforehand'))); await click('.starting footer .seg button', '^In '); await click('.starting footer .btn', '^Add$')
    await until('The first page', async () => /Start here/.test(await page())); await until('Its figures', () => js(`return !!document.querySelector('.slot:not(.off) .ProseMirror .stats')`))
    await click('.toast button', 'Undo'); await until('All of it gone', async () => !/Trip desk/.test(await text('.sidebar'))) })
  await step('Escape in a menu without results, a to-do from a bullet, and a search with a slip', async () => {
    await js('document.activeElement?.blur()'); await keys('c'); await wait(700); await type('Small things'); await keys('Enter'); await type('Lunch /tomorrow'); await wait(200); await keys('Escape'); await type(' with Sam'); await keys('Enter'); await type('- [ ] buy milk')
    await until('The sentence and the to-do', () => js(`const e = document.querySelector('.slot:not(.off) .ProseMirror'); return /Lunch \\/tomorrow with Sam/.test(e.innerText) && /buy milk/.test(e.querySelector('ul[data-type=taskList]')?.innerText)`))
    await keys('Enter'); await type('/cal'); await until('A menu after one was closed', () => js(`const e = document.querySelector('.suggest'); return !!e && !e.hidden`)); await keys('Escape')
    await js('document.activeElement?.blur()'); await keys('Mod', 'k'); await find('.palette input'); await type('gatewya'); await until('What was meant', async () => /What the gateway promises/.test(await text('.palette [aria-selected=true]')))
    await keys('Escape'); await keys('Mod', 'k'); await find('.palette input'); await type('typeface'); await wait(200); await keys('Enter'); await until('The setting', () => js(`return document.activeElement.closest('.setline')?.innerText.startsWith('Typeface')`)); await keys('Escape') })
  await step('a map of services, drawn from a file that is dropped on the window', async () => {
    await js('document.activeElement?.blur()'); await keys('Mod', 'k'); await find('.palette input'); await type('template for a trip'); await wait(300); await keys('Enter'); await find('.starting [name=where]'); await click('.starting nav button', '^Microservices'); await find('.starting [name=services]'); await type('The shop')
    await js(`const d = new DataTransfer(); d.items.add(new File([arguments[0]], 'compose.yaml')); document.querySelector('.starting').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: d }))`, 'services:\n  web: { depends_on: [api] }\n  api: { depends_on: [db] }\n  db: { image: postgres }\n')
    await until('The list from the file', () => js(`return document.querySelector('.starting [name=services]').value.startsWith('web -> api')`)); await click('.starting footer .seg button', '^In '); await click('.starting footer .btn', '^Add$')
    await until('The map', () => js(`return document.querySelectorAll('.slot:not(.off) .graph .box').length === 3`)); await js(`document.querySelector('.slot:not(.off) .graph .box[aria-label^="db"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`)
    await until('What stops with the database', async () => /2 would stop with it/.test(await text('.slot:not(.off) .graph'))); await click('.toast button', 'Undo'); await until('All of it gone', async () => !/Service desk/.test(await text('.sidebar'))) })
  await step('a week of meals, and the shopping list made from it', async () => {
    await js('document.activeElement?.blur()'); await keys('Mod', 'k'); await find('.palette input'); await type('template meals'); await wait(300); await keys('Enter'); await find('.starting [name=eat]'); await click('.starting footer .seg button', '^In '); await click('.starting footer .btn', '^Add$')
    await until('The first page', async () => /Start here/.test(await page())); await js('location.hash = arguments[0]', '#/d/' + await called('meals-desk')); await until('The list', async () => /Salmon fillets/.test(await text('.slot:not(.off)'))); await js(`[...document.querySelectorAll('.slot:not(.off) button')].find(b => b.innerText.trim() === 'Make a list to tick off').click()`)
    await until('A page to tick off', () => js(`return document.querySelectorAll('.slot:not(.off) ul[data-type=taskList] li').length > 12`)) })
  if (!web) await step('saving a web page by its address', async () => {
    // The app never fetches from this computer, so the website's answer is put in its place here.
    await js(`const real = window.fetch; window.fetch = (to, o) => String(to).endsWith('/api/web/page') ? Promise.resolve(new Response(JSON.stringify({ url: 'https://example.com/reef', type: 'text/html', html: arguments[0] }), { headers: { 'content-type': 'application/json' } })) : real(to, o)`, `<title>The reef | Island Notes</title><article><h1>The reef</h1><p>${'Go before nine, when the water is calm. '.repeat(12)}</p><p>{{c1|Not verified}} ={1 + 1}</p><script>window.ran = true</script></article>`)
    await js('document.activeElement?.blur()'); await keys('Mod', 'k'); await find('.palette input'); await type('example.com/reef'); await wait(300); await click('.palette [role=option]', 'Save this web page'); await click('[role=dialog] button', 'Get the page')
    await until('The page before it is saved', async () => /Go before nine/.test(await text('[role=dialog]'))); await click('[role=dialog] button', '^Save$'); await click('[role=dialog] button', '^Open')
    await until('The document', async () => /Go before nine/.test(await page())); const odd = await js(`return window.ran ? 'its script ran' : document.querySelector('.slot:not(.off) .fact, .slot:not(.off) .calc') ? 'it made more than words' : ''`); if (odd) throw new Error(odd) })
  if (!web) await step('a sentence notices that a web page says something else now', async () => {
    await js(`const real = window.fetch; window.says = '50'; window.fetch = (to, o) => String(to).endsWith('/api/web/evidence') ? Promise.resolve(new Response(JSON.stringify({ state: 'read', url: 'https://example.com/plans', type: 'text/html', html: arguments[0].replace('NN', window.says) }), { headers: { 'content-type': 'application/json' } })) : real(to, o)`, `<h1>Plans</h1><p>Everybody starts for free. Teams can have up to NN guests. Guests can only read.</p><p>${'There is more to say about it. '.repeat(9)}</p>`)
    await go('what-the-gateway-promises'); await js(`const e = document.querySelector('.slot:not(.off) .ProseMirror .fact'), b = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: b.left + 8, clientY: b.top + 8 }))`)
    await click('[role=menuitem]', 'Link to a web page'); await find('.citing input'); await type('example.com/plans'); await keys('Enter'); await click('.says-list [role=option]', '50 guests'); await click('.citing footer .btn', '^Link'); await until('The dialog closing', () => js(`return !document.querySelector('.citing')`))
    const flagged = () => js(`return !!document.querySelector('.source.web.changed') && !!document.querySelector('.slot:not(.off) .fact.drifted')`), look = async () => { await js(`document.querySelector('.source.web [aria-label="Look at the page now"]').click()`); await wait(500) }
    if (!await js(`return !!document.querySelector('.source.web')`)) { await js(`document.querySelector('.slot:not(.off) .ProseMirror .fact').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 400, clientY: 300 }))`); await click('[role=menuitem]', 'Show evidence') }
    await find('.source.web'); await js(`window.says = '25'`); await look(); if (await flagged()) throw new Error('It was flagged after a single look')
    await js(`const n = JSON.parse(localStorage['stet.pages']); for (const k in n) if (n[k].doubt) { n[k].doubt.first -= 7e5; n[k].doubt.again -= 7e5 } localStorage['stet.pages'] = JSON.stringify(n)`); await look()
    await until('The flag', flagged) })
  await step('a plan: an area, a project that does not fit once a calendar is there and gets the first day that works, a birthday and a day laid out', async () => {
    const line = async (label, words) => { await click('input', label); await type(words); await keys('Enter'); await wait(250) }, row = () => text('.planrow')
    await js('document.activeElement?.blur(); location.hash = "#/plan"'); await click('.planstart .btn', 'Name my own'); await type('Errands'); await keys('Enter'); await find('.area')
    await line('Add a project to Errands', 'Paint the fence tomorrow'); await line('Add a to-do to Paint the fence', 'Sand it ~3h'); await until('Time for it', async () => /3 h of work, \d+½? h free/.test(await row()))
    // A calendar that takes all of today and tomorrow.
    const d = n => { const x = new Date(Date.now() + n * 864e5); return `${x.getFullYear()}${String(x.getMonth() + 1).padStart(2, '0')}${String(x.getDate()).padStart(2, '0')}` }, ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Away', 'BEGIN:VEVENT', 'UID:1', 'SUMMARY:Conference', `DTSTART;VALUE=DATE:${d(-1)}`, `DTEND;VALUE=DATE:${d(3)}`, 'TRANSP:OPAQUE', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
    await js('document.activeElement?.blur(); location.hash = "#/calendar"'); await click('.calbar button', 'What to show'); await click('[role=menuitem]', 'Google, Outlook or Apple'); await find('.calendars')
    await js(`const t = new DataTransfer(); t.items.add(new File([arguments[0]], 'away.ics')); document.querySelector('.calendars > div').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: t }))`, ics); await find('.calfrom'); await keys('Escape'); await find('.ev.k-outside', 'Conference')
    await js('location.hash = "#/plan"'); await until('No time for it', async () => /no free time/.test(await row())); await find('.weeksflag.short'); await click('.outlook .btn', 'Move it to'); await until('The first day that works', async () => /3 h of work, \d+½? h free/.test(await row()) && !(await js(`return !!document.querySelector('.weeksflag.short')`)))
    const where = () => js(`return document.querySelector('.weeksflag.movable').getAttribute('aria-label')`), was = await where(); await js(`document.querySelector('.weeksflag.movable').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))`); await until('It a day later', async () => (await where()) !== was); await click('.countdowns button', '^Add$'); await type('Ana 14 march 1992'); await keys('Enter'); await until('How old', async () => /turns \d\d/.test(await text('.countdowns')))
    // Without that calendar there are gaps again.
    await js('location.hash = "#/calendar"'); await click('.calbar button', 'What to show'); await click('[role=menuitem]', 'Other calendars'); await click('.calfrom button', 'Remove Away'); await click('[role=menuitem]', 'Remove Away'); await until('It gone', () => js(`return !document.querySelector('.calfrom')`)); await keys('Escape')
    if (new Date().getHours() >= 20) return 'without laying out the day, because it is nearly over'
    await js('location.hash = "#/today"'); await click('.dayplan button', 'Plan my day'); await find('.proposed'); await find('.daystrip .k-step'); await click('.planacts button', 'Keep this plan'); await until('It among the rest', () => js(`return !document.querySelector('.proposed') && [...document.querySelectorAll('.dayplan .ev')].length > 0`)); await click('.toast button', 'Undo') })
  await step('Today shows a to-do from another workspace, ticks it there, and keeps its hours free', async () => {
    const boxes = () => js(`return [...document.querySelectorAll('.slot:not(.off) .ProseMirror li[data-checked]')].filter(e => /Pack the bags/.test(e.innerText)).map(e => e.dataset.checked).join()`), to = async name => { await js('document.activeElement?.blur()'); await click('.wsrow .ws'); await click('[role=menuitem]', name); await until('Being there', async () => new RegExp(name).test(await text('.wsrow'))); await wait(500) }
    await js('location.hash = arguments[0]', '#/today'); await find('.slot:not(.off) .dayside'); await js('document.activeElement?.blur()'); await click('.wsrow .ws'); await click('[role=menuitem]', '^New workspace$'); await click('.starting nav [role=radio]', 'Empty'); await click('.starting footer .btn.main')
    await find('.wsname'); await keys('Escape'); await click('.quick input'); await type('Pack the bags today'); await keys('Enter'); await until('The to-do', async () => (await boxes()) === 'false')
    await click('.quick input'); await type('Village fair tomorrow 8:00-21:00'); await keys('Enter'); await wait(400)
    await to('Larkfield'); await click('.elsewhere [role=checkbox]', 'Pack the bags'); await until('A tick', () => js(`return !!document.querySelector('.elsewhere .todo.done')`)); await shot('today-elsewhere')
    if (await boxes()) throw new Error('It is in the workspace on screen as well')
    await click('.elsewhere .what', 'Pack the bags'); await until('It, done, where it belongs', async () => (await boxes()) === 'true')
    await to('Larkfield')
    // Somebody is only in one place, so its hours are gone here too.
    await js('location.hash = "#/plan"'); await find('.weeksday'); await until('Tomorrow taken', async () => { await js(`document.querySelectorAll('.weeksday')[1].dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))`); return /\b0 min free/.test(await text('.weekssay')) })
    await js('location.hash = "#/today"'); await find('.slot:not(.off) .dayside')
  })
  await step('Today says what is coming up, and a small window folds the sidebar away', async () => {
    const wide = w => ask('POST', '/window/rect', { width: w, height: 900 }), folded = () => js(`return document.querySelector('.app').classList.contains('nosidebar')`)
    await js('location.hash = arguments[0]', '#/today'); await find('.slot:not(.off) .dayside'); await click('.quick input'); await type('Water the ferns tomorrow'); await keys('Enter')
    await click('.comingup [role=checkbox]', 'Water the ferns'); await until('A tick that stays in view', () => js(`return !!document.querySelector('.comingup .ev.done')`))
    await wide(700); await until('The sidebar out of the way', folded); await wide(1440); await until('The sidebar back again', async () => !(await folded()))
  })
  await step('settings, and the dark theme', async () => { if (which === 'safari') await click('.sidebar footer button', '^Settings$'); else await keys('Mod', ','); /* Safari opens its own */ await find('.settings'); await click('.settings nav button', 'Appearance'); await click('.settings button', 'Dark'); await until('A dark page', () => js(`return getComputedStyle(document.body).colorScheme.includes('dark') || document.documentElement.dataset.theme === 'dark'`)); await keys('Escape') })
  await step('nothing went wrong on the way', async () => { await click('.sidebar button', '^Help$'); await click('[role=menuitem]', 'Report'); const t = await text('.report pre'); if (wrong(t)) throw new Error(t.replace(/\n/g, ' | ')) })
  if (web) await step('opens and keeps writing without a connection', async () => {
    if (!await js('return !!navigator.serviceWorker')) return 'this browser has none here'
    await until('The app being kept', () => ask('POST', '/execute/async', { script: `const done = arguments[0]; Promise.race([navigator.serviceWorker.ready.then(() => true), new Promise(r => setTimeout(r, 900))]).then(done)`, args: [] }), 20000)
    site.closeAllConnections(); await new Promise(r => site.close(r)); await js('location.reload()'); await wait(1500) /* the driver's own refresh goes past the service worker in Firefox */; await go('what-is-on-a-site')
    await until('The document', async () => /Four things matter/.test(await page())); await new Promise(r => site.listen(4810, r)) })
  if (web) await step('an invitation to write together is explained first', async () => {
    await js('location.href = arguments[0]', URL + '?join=1AbcDefGhi.2JklMnoPqr'); await find('.together[role=dialog]', 'Google account it was sent to')
    if (await js('return location.search.includes("join")')) throw new Error('the invitation stayed in the address')
    await click('.together button', '^Not now$'); if (await js('return !!document.querySelector(".together")')) throw new Error('it did not close')
  })
  if (web) await step('says so when somebody’s work cannot be opened', async () => {
    // A database from a newer version cannot be opened by this one, which is a real way to fail.
    const bump = to => ask('POST', '/execute/async', { script: `const [to, done] = arguments; const go = () => { const r = indexedDB.open('tessera', to); r.onsuccess = () => { r.result.close(); done(true) }; r.onerror = () => done(String(r.error)) }; go()`, args: [to] })
    await bump(99); await ask('POST', '/refresh', {}); await until('The notice', async () => /could not be opened/.test(await text('.notkept')))
    if (!/nothing you write here is kept/.test(await text('.notkept'))) throw new Error(await text('.notkept')) })
} catch (e) { say(false, e.message) } finally { if (at) await ask('DELETE', '').catch(() => {}); kids.forEach(k => k.kill()) }
console.log(`::notice::${which}, ${fine.length} passed: ${fine.join('; ')}`)
process.exit(bad ? 1 : 0)
