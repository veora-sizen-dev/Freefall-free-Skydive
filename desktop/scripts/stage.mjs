// Everything the installer needs besides the app, in stage/: the python.org
// embeddable Python with the brain and its hash-locked wheels, the native
// host, and the licences. Runs on Windows, and on macOS or Linux as a cross
// build. The pins are the same as in clients/windows/packaging/build-msi.ps1.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const PYTHON = '3.13.17'
const SHA256 = '9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38'
const win = process.platform === 'win32'
const root = resolve('..')
const stage = resolve('stage')
const cache = resolve('.cache')
const py = join(stage, 'python')
const site = join(py, 'Lib', 'site-packages')
const run = (cmd, args, o = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'], ...o })
const rm = (p) => rmSync(p, { recursive: true, force: true })

rm(stage)
for (const d of [cache, site, join(stage, 'bin'), join(stage, 'licenses')]) mkdirSync(d, { recursive: true })

console.log('1/4 native host')
const target = win ? 'x86_64-pc-windows-msvc' : 'x86_64-pc-windows-gnu'
const cargoHome = process.env.CARGO_HOME ?? join(homedir(), '.cargo')
run('cargo', [win ? 'build' : 'zigbuild', '--locked', '--release', '-p', 'freefall-windows', '--bin', 'freefall-windows', '--target', target], {
  cwd: join(root, 'clients'),
  // No paths of this computer in the binary.
  env: { ...process.env, RUSTFLAGS: `--remap-path-prefix=${root}=tiller --remap-path-prefix=${cargoHome}=cargo` },
})
cpSync(join(root, 'clients', 'target', target, 'release', 'freefall-windows.exe'), join(stage, 'bin', 'freefall-windows.exe'))

console.log(`2/4 Python ${PYTHON}`)
const zip = join(cache, `python-${PYTHON}-embed-amd64.zip`)
if (!existsSync(zip)) {
  const r = await fetch(`https://www.python.org/ftp/python/${PYTHON}/python-${PYTHON}-embed-amd64.zip`)
  if (!r.ok) throw new Error(`python.org answered ${r.status}`)
  writeFileSync(zip, Buffer.from(await r.arrayBuffer()))
}
const sum = createHash('sha256').update(readFileSync(zip)).digest('hex')
if (sum !== SHA256) {
  rm(zip)
  throw new Error(`the Python archive has SHA-256 ${sum}, expected ${SHA256}`)
}
// Windows' own tar: the one of Git Bash comes first on some paths and reads no zip.
if (win) run(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', zip, '-C', py])
else run('unzip', ['-q', '-o', zip, '-d', py])
const pth = readdirSync(py).filter((f) => /^python\d+\._pth$/.test(f))
if (pth.length !== 1) throw new Error('expected one python*._pth file')
// This file is the whole sys.path: no variable or folder of the user adds to it.
writeFileSync(join(py, pth[0]), [pth[0].replace('._pth', '.zip'), '.', 'Lib\\site-packages', 'import site', ''].join('\r\n'))

console.log('3/4 the brain and its locked wheels')
run('uv', ['pip', 'install', '--no-config', '--target', site, '--python-platform', 'x86_64-pc-windows-msvc', '--python-version', '3.13', '--only-binary', ':all:', '--no-deps',
  '--require-hashes', '--index-url', 'https://pypi.org/simple', '--link-mode', 'copy', '-r', join(root, 'scripts', 'brain-lock-windows.txt'), '-r', 'scripts/speech-lock-windows.txt'])
cpSync(join(root, 'src', 'freefall'), join(site, 'freefall'), { recursive: true, filter: (f) => !f.includes('__pycache__') })
// What the brain never runs (the same list as the MSI build).
for (const f of ['setuptools', '_distutils_hack', 'distutils-precedence.pth', 'adodbapi', 'isapi', 'pythonwin', 'win32com', 'win32comext', 'pythoncom.py', 'bin', '.lock',
  'win32/Demos', 'win32/test', 'win32/scripts', 'win32/include', 'win32/libs']) rm(join(site, f))
for (const f of readdirSync(site)) if (/^setuptools-.*\.dist-info$/.test(f)) rm(join(site, f))
const keep = ['win32api.pyd', 'win32job.pyd', '_win32sysloader.pyd']
for (const f of readdirSync(join(site, 'win32'))) if (/\.(exe|dll|pyd)$/.test(f) && !keep.includes(f)) rm(join(site, 'win32', f))
for (const f of readdirSync(join(site, 'pywin32_system32'))) if (/^pythoncom/.test(f)) rm(join(site, 'pywin32_system32', f))
if (!existsSync(join(site, 'win32', 'win32api.pyd'))) throw new Error('pywin32 changed its layout')
for (const f of readdirSync(site, { recursive: true })) if (String(f).endsWith('direct_url.json')) rm(join(site, String(f)))
// Byte code once, here: the first start is faster and nothing is written later.
run('uv', ['run', '--no-config', '--no-project', '--python', '3.13', 'python', '-I', '-B', '-m', 'compileall', '-f', '-q', '-j', '0', '--invalidation-mode', 'unchecked-hash', '-s', py, '-p', 'python', join(py, 'Lib')])
if (win) run(join(py, 'python.exe'), ['-I', '-B', '-c', 'import freefall.cli, onnxruntime, win32job; print("the bundled brain loads")'])

console.log('4/4 licences')
const out = join(stage, 'licenses')
cpSync(join(root, 'LICENSE'), join(out, 'Freefall-LICENSE.txt'))
renameSync(join(py, 'LICENSE.txt'), join(out, 'Python-LICENSE.txt'))
const texts = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice|unlicense)/i.test(f) && !/\.(js|ts)$/.test(f)) : [])
const section = (name, licence, dir) => {
  const files = texts(dir)
  return `${'='.repeat(72)}\n${name}  (${licence ?? 'see text'})\n\n${files.map((f) => readFileSync(join(dir, f), 'utf8')).join('\n') || 'The package carries no licence file; the identifier above is the licence it declares.'}\n`
}
const npm = ['react', 'react-dom', 'scheduler', 'framer-motion', 'motion-dom', 'motion-utils', 'zod', 'tailwindcss', 'tslib'].filter((n) => existsSync(join('node_modules', n)))
writeFileSync(join(out, 'JavaScript.txt'), npm.map((n) => {
  const p = JSON.parse(readFileSync(join('node_modules', n, 'package.json')))
  return section(`${n} ${p.version}`, p.license, join('node_modules', n))
}).join('\n'))
const meta = JSON.parse(execFileSync('cargo', ['metadata', '--locked', '--format-version', '1', '--filter-platform', target], { cwd: join(root, 'clients'), maxBuffer: 1 << 28 }))
const used = new Set()
const walk = (id) => {
  if (used.has(id)) return
  used.add(id)
  for (const d of meta.resolve.nodes.find((n) => n.id === id).deps) if (d.dep_kinds.some((k) => k.kind === null)) walk(d.pkg)
}
walk(meta.packages.find((p) => p.name === 'freefall-windows').id)
writeFileSync(join(out, 'Rust.txt'), meta.packages.filter((p) => used.has(p.id) && p.source).map((p) => section(`${p.name} ${p.version}`, p.license, join(p.manifest_path, '..'))).join('\n'))
writeFileSync(join(out, 'README.txt'), `Tiller is built on Freefall (MIT, Freefall-LICENSE.txt) and is not made or endorsed by its authors.\r\nPython packages keep their licences in python\\Lib\\site-packages\\*.dist-info.\r\nElectron and Chromium licences are next to Tiller.exe.\r\n`)
console.log('stage/ is ready')
