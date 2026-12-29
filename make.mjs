/**
 * Works with a packed app, which is the file that installed copies update from.
 *   node make.mjs unpack <file> <folder>
 *   node make.mjs app <unpacked folder> <out>      prints where Tessalore.app is
 *   node make.mjs install <unpacked folder>        puts it in Applications and opens it
 */
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'

const [what, from, to] = process.argv.slice(2), PARTS = ['desktop', 'server', 'dist', 'product.json', 'build.json']
const read = at => JSON.parse(readFileSync(at, 'utf8'))
const run = (cmd, ...args) => { const r = spawnSync(cmd, args, { encoding: 'utf8' }); if (r.status !== 0) { console.error(`::error::${cmd}: ${r.stderr}`); process.exit(1) } }

async function make(out) {
  const { packager } = await import('@electron/packager'), src = path.join(mkdtempSync(path.join(tmpdir(), 'app-')), 'src')
  for (const part of PARTS) cpSync(path.join(from, part), path.join(src, part), { recursive: true })
  const product = read(path.join(src, 'product.json')), info = read(path.join(src, 'build.json'))
  writeFileSync(path.join(src, 'package.json'), JSON.stringify({ name: product.name.toLowerCase(), productName: product.name, version: info.version, type: 'module', main: 'desktop/boot.mjs' }))
  const [made] = await packager({
    dir: src, out: path.resolve(out), overwrite: true, prune: false, asar: false, quiet: true, platform: 'darwin', arch: process.arch,
    name: product.name, appBundleId: product.id, appVersion: info.version, buildVersion: String(info.build), appCopyright: product.company,
    electronVersion: read(new URL('about.json', import.meta.url)).electron, icon: path.join(src, 'desktop/icon.icns'), appCategoryType: 'public.app-category.productivity',
  })
  const app = path.join(made, product.name + '.app')
  if (process.platform === 'darwin') run('codesign', '--force', '--deep', '--sign', '-', app)
  return app
}

if (what === 'unpack') {
  for (const [name, text] of Object.entries(JSON.parse(gunzipSync(readFileSync(from))))) {
    const at = path.resolve(to, name)
    if (!at.startsWith(path.resolve(to) + path.sep) || !PARTS.includes(name.split('/')[0])) throw new Error(`Unexpected file ${name}`)
    mkdirSync(path.dirname(at), { recursive: true }); writeFileSync(at, Buffer.from(text, 'base64'))
  }
} else if (what === 'app') console.log(await make(to))
else if (what === 'install') {
  const app = await make(mkdtempSync(path.join(tmpdir(), 'made-'))), place = '/Applications/' + path.basename(app)
  rmSync(place, { recursive: true, force: true }); run('ditto', app, place); run('open', place); console.log(place)
} else { console.error('Say unpack, app or install'); process.exit(1) }
