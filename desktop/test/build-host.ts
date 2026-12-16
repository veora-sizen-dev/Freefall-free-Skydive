// Once, before any test file: the native host the engine tests start.
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

export default function (): void {
  execFileSync('cargo', ['build', '--locked', '-q', '-p', 'freefall-windows'], { cwd: resolve(__dirname, '../../clients'), stdio: 'inherit' })
}
