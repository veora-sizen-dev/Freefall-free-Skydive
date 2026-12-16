// Writes docs/WINDOWS_TEST_CASES.md and the result tables in
// docs/WINDOWS_VALIDATION_REPORT.md from cases.json and any number of
// results.json files made by validate.ps1 on Windows:
//   node validation/report.mjs [results.json ...]
// Without a result for a Windows version, every case there is blocked.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const BLOCKED = 'BLOCKED — REQUIRES WINDOWS'
const STATUSES = ['PASS', 'FAIL', 'BLOCKED', 'NOT TESTED']

/** Which column a run belongs to. Server is never Windows 10 or 11. */
export function platform(metadata) {
  if (metadata.client !== true) return 'Windows Server'
  const build = Number(/build (\d+)/.exec(metadata.windows)?.[1])
  if (!build) throw new Error(`no build number in "${metadata.windows}"`)
  return build >= 22000 ? 'Windows 11' : 'Windows 10'
}

/** { column: { caseId: status } }; Windows 10 and 11 are always there. */
export function table(cases, runs) {
  const columns = { 'Windows 10': {}, 'Windows 11': {} }
  for (const run of runs) {
    const column = (columns[platform(run.metadata)] ??= {})
    for (const r of run.results) {
      if (!STATUSES.includes(r.status)) throw new Error(`${r.id}: unknown status ${r.status}`)
      if (r.status === 'PASS' && !cases.find((c) => c.id === r.id)?.auto) {
        const kinds = cases.find((c) => c.id === r.id)?.evidence ?? []
        for (const k of kinds) if (!r[k]?.length) throw new Error(`${r.id}: PASS without ${k}`)
      }
      // Of several runs the worst counts.
      const rank = ['PASS', 'NOT TESTED', 'BLOCKED', 'FAIL']
      if (rank.indexOf(r.status) >= rank.indexOf(column[r.id] ?? 'PASS')) column[r.id] = r.status
    }
  }
  for (const c of Object.values(columns)) {
    const none = Object.keys(c).length === 0
    for (const { id } of cases) c[id] ??= none ? BLOCKED : 'NOT TESTED'
  }
  return columns
}

export function markdown(cases, columns) {
  const names = Object.keys(columns)
  const row = (cells) => `| ${cells.join(' | ')} |`
  const line = (n) => row(Array(n).fill('---'))
  const count = (ids, column, status) => ids.filter((id) => columns[column][id].startsWith(status)).length
  const ids = cases.map((c) => c.id)
  const out = [`${cases.length} cases, of which ${cases.filter((c) => c.auto).length} are automated.`, '']
  out.push(row(['', ...STATUSES]), line(5))
  for (const n of names) out.push(row([n, ...STATUSES.map((s) => count(ids, n, s))]))
  out.push('', '### Features by Windows version (passed / all cases)', '', row(['Feature', ...names]), line(names.length + 1))
  for (const area of new Set(cases.map((c) => c.area))) {
    const mine = cases.filter((c) => c.area === area).map((c) => c.id)
    out.push(row([area, ...names.map((n) => `${count(mine, n, 'PASS')} / ${mine.length}${mine.every((id) => columns[n][id] === BLOCKED) ? ', blocked' : ''}`)]))
  }
  out.push('', '### Every case', '', row(['ID', 'Case', 'How', ...names]), line(names.length + 3))
  for (const c of cases) out.push(row([c.id, c.name, c.auto ? 'automated' : 'by hand', ...names.map((n) => columns[n][c.id])]))
  return out.join('\n')
}

function caseList(cases) {
  const out = []
  for (const area of new Set(cases.map((c) => c.area))) {
    out.push(`## ${area}`, '')
    for (const c of cases.filter((x) => x.area === area)) {
      out.push(`### ${c.id}: ${c.name}`, '', ...c.steps.map((s, i) => `${i + 1}. ${s}`), '', `- **Expected:** ${c.expect}`)
      out.push(c.auto ? `- **Automated:** ${c.auto}` : `- **By hand.** Evidence for a pass: ${c.evidence.join(', ')}`)
      if (c.needs) out.push(`- **Needs:** ${c.needs}`)
      out.push('')
    }
  }
  return out.join('\n').trimEnd() + '\n'
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const here = dirname(fileURLToPath(import.meta.url))
  const docs = join(here, '../../docs')
  // PowerShell 5.1 writes a byte order mark.
  const read = (f) => JSON.parse(readFileSync(f, 'utf8').replace(/^﻿/, ''))
  const { cases } = read(join(here, 'cases.json'))
  const between = (file, name, text) => {
    const old = readFileSync(file, 'utf8')
    const [a, b] = [`<!-- ${name}:start -->`, `<!-- ${name}:end -->`]
    if (!old.includes(a) || !old.includes(b)) throw new Error(`${file} has no ${name} markers`)
    writeFileSync(file, `${old.split(a)[0]}${a}\n${text.trimEnd()}\n${b}${old.split(b)[1]}`)
  }
  between(join(docs, 'WINDOWS_TEST_CASES.md'), 'cases', caseList(cases))
  between(join(docs, 'WINDOWS_VALIDATION_REPORT.md'), 'results', markdown(cases, table(cases, process.argv.slice(2).map(read))))
}
