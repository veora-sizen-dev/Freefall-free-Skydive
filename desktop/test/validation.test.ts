// The Windows cases, the scripts that run them and the report must agree.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain JavaScript without types
import { BLOCKED, platform, table } from '../validation/report.mjs'

const read = (f: string): string => readFileSync(join(__dirname, '..', f), 'utf8')
type Case = { id: string; auto: string | null; evidence: string[] }
const cases = JSON.parse(read('validation/cases.json')).cases as Case[]
const run = (windows: string, client: boolean, results: object[]) => ({ metadata: { windows, client }, results })

describe('windows cases', () => {
  it('have their own number, and evidence or a real test', () => {
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length)
    const rust = read('../clients/windows/tests/e2e_windows.rs')
    const installer = [...read('scripts/verify-windows.ps1').matchAll(/(?:Check|Row) "([^"]+)"/g)].map((m) => m[1]!)
    for (const c of cases) {
      const [kind, name = ''] = c.auto?.split(/:(.*)/s) ?? []
      if (kind === 'e2e') expect(rust, c.id).toContain(`fn ${name}()`)
      else if (kind === 'install') expect(installer.some((i) => name.endsWith('*') ? i.startsWith(name.slice(0, -1)) : i === name), c.id).toBe(true)
      else if (kind === undefined) expect(c.evidence.length, c.id).toBeGreaterThan(0)
      else expect(['perf:starts', 'perf:idle']).toContain(c.auto)
    }
  })
  it('are blocked until a run on that Windows version exists', () => {
    const t = table(cases, [run('Microsoft Windows Server 2025 (build 26100.1)', false, [{ id: cases[0]!.id, status: 'PASS' }])])
    expect(t['Windows Server'][cases[0]!.id]).toBe('PASS')
    expect(Object.values(t['Windows 10']).every((s) => s === BLOCKED)).toBe(true)
    expect(Object.values(t['Windows 11']).every((s) => s === BLOCKED)).toBe(true)
    expect(platform({ client: true, windows: 'Microsoft Windows 11 Pro 24H2 (build 26100.1)' })).toBe('Windows 11')
    expect(platform({ client: true, windows: 'Microsoft Windows 10 Pro 22H2 (build 19045.1)' })).toBe('Windows 10')
  })
  it('do not pass without the evidence, and one failure outweighs a pass', () => {
    const hand = cases.find((c) => !c.auto)!
    const win11 = 'Windows 11 (build 26100.1)'
    expect(() => table(cases, [run(win11, true, [{ id: hand.id, status: 'PASS', screenshot: [], video: [] }])])).toThrow('PASS without')
    const id = cases[0]!.id
    const t = table(cases, [run(win11, true, [{ id, status: 'FAIL' }]), run(win11, true, [{ id, status: 'PASS' }])])
    expect(t['Windows 11'][id]).toBe('FAIL')
    expect(t['Windows 11'][cases[1]!.id]).toBe('NOT TESTED')
  })
})
