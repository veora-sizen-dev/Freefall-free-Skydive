// The app icon from one drawing: assets/icon.svg -> icon.png and icon.ico.
import { chromium } from 'playwright'
import { readFileSync, writeFileSync } from 'node:fs'

const svg = readFileSync('assets/icon.svg', 'utf8')
const b = await chromium.launch()
const shot = async (size) => {
  const p = await b.newPage({ viewport: { width: size, height: size } })
  await p.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`)
  return p.screenshot({ omitBackground: true })
}
writeFileSync('assets/icon.png', await shot(512))
const sizes = [16, 24, 32, 48, 64, 128, 256]
const images = await Promise.all(sizes.map(shot))
const head = Buffer.alloc(6 + 16 * sizes.length)
head.writeUInt16LE(1, 2)
head.writeUInt16LE(sizes.length, 4)
let at = head.length
sizes.forEach((s, i) => {
  const o = 6 + 16 * i
  head.writeUInt8(s % 256, o)
  head.writeUInt8(s % 256, o + 1)
  head.writeUInt16LE(1, o + 4)
  head.writeUInt16LE(32, o + 6)
  head.writeUInt32LE(images[i].length, o + 8)
  head.writeUInt32LE(at, o + 12)
  at += images[i].length
})
writeFileSync('assets/icon.ico', Buffer.concat([head, ...images]))
await b.close()
