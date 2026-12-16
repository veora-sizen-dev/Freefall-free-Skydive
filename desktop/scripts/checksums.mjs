import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
const files = readdirSync('release').filter((f) => f.endsWith('.exe')).sort()
if (!files.length) throw new Error('no .exe in release/')
const text = files.map((f) => `${createHash('sha256').update(readFileSync(`release/${f}`)).digest('hex')}  ${f}`).join('\n') + '\n'
writeFileSync('release/SHA256SUMS.txt', text)
process.stdout.write(text)
