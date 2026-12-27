/**
 * node make-app.mjs <build number> <folder> [--arch arm64|x64] [--platform darwin]
 * Makes Tessalore.app from the released app, which is the signed file that installed copies update from.
 * Nothing is built from source here. A file that is not signed with the maker's key is refused.
 */
import { spawnSync } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { packager } from '@electron/packager'

const FROM = 'https://raw.githubusercontent.com/huntermacias/tessera-releases/app/'
const KEY = 'MCowBQYDK2VwAyEA5VSPvBMX952OSYvn49b7xoK70ejw+oNi499ThphdU5s='
const ELECTRON = '45.8.2'

const [build, out] = process.argv.slice(2), arg = name => { const i = process.argv.indexOf('--' + name); return i < 0 ? null : process.argv[i + 1] }
const stop = said => { console.error(`::error::${said}`); process.exit(1) }
const get = async file => { const answer = await fetch(FROM + file); if (!answer.ok) stop(`${file} answered ${answer.status}`); return Buffer.from(await answer.arrayBuffer()) }

const latest = JSON.parse(await get('latest.json'))
if (String(latest.build) !== build) stop(`The released app is build ${latest.build} (${latest.version}), and this job was asked for ${build}.`)
const vouched = Buffer.from('tessera app update 1\n' + JSON.stringify([latest.build, latest.version, latest.commit, latest.shell, latest.file, latest.sha256]))
const key = createPublicKey({ key: Buffer.from(KEY, 'base64'), format: 'der', type: 'spki' })
if (!latest.signatures.some(s => verify(null, vouched, key, Buffer.from(s, 'base64')))) stop('The released app is not signed with the key of its maker.')
const data = await get(encodeURIComponent(latest.file))
if (createHash('sha256').update(data).digest('hex') !== latest.sha256) stop('The released app did not arrive whole.')

const src = mkdtempSync(path.join(tmpdir(), 'app-'))
for (const [name, text] of Object.entries(JSON.parse(gunzipSync(data)))) {
  const at = path.resolve(src, name)
  if (!at.startsWith(src + path.sep)) stop(`Unexpected file ${name}`)
  mkdirSync(path.dirname(at), { recursive: true }); writeFileSync(at, Buffer.from(text, 'base64'))
}
const product = JSON.parse(readFileSync(path.join(src, 'product.json')))
writeFileSync(path.join(src, 'package.json'), JSON.stringify({ name: product.name.toLowerCase().replace(/\W+/g, '-'), productName: product.name, version: latest.version, type: 'module', main: 'desktop/boot.mjs' }, null, 2))

const platform = arg('platform') ?? process.platform
const [made] = await packager({
  dir: src, out: path.resolve(out), overwrite: true, prune: false, asar: false, quiet: true, platform, arch: arg('arch') ?? process.arch,
  name: product.name, appBundleId: product.id, appVersion: latest.version, buildVersion: String(latest.build), appCopyright: product.company,
  electronVersion: ELECTRON, icon: path.join(src, 'desktop/icon.icns'), appCategoryType: 'public.app-category.productivity',
})
const app = path.join(made, product.name + '.app')
if (!existsSync(app)) stop('No app was made.')
// Changing the bundle undoes the signature it came with, and a Mac does not start an app without one.
if (process.platform === 'darwin') { const r = spawnSync('codesign', ['--force', '--deep', '--sign', '-', app], { encoding: 'utf8' }); if (r.status !== 0) stop('codesign: ' + r.stderr) }
console.log(app)
