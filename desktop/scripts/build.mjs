import { build } from 'esbuild'
import { build as vite } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { rmSync } from 'node:fs'

rmSync('dist', { recursive: true, force: true })
const node = { bundle: true, platform: 'node', format: 'cjs', target: 'node24', external: ['electron'], logLevel: 'warning' }
await build({ ...node, entryPoints: ['src/main/index.ts'], outfile: 'dist/main/index.cjs' })
await build({ ...node, entryPoints: ['src/preload/index.ts'], outfile: 'dist/main/preload.cjs' })
await vite({
  configFile: false,
  root: 'src/renderer',
  base: './',
  logLevel: 'warn',
  plugins: [react(), tailwind()],
  build: { outDir: '../../dist/renderer', emptyOutDir: true, target: 'chrome140', chunkSizeWarningLimit: 900 },
})
