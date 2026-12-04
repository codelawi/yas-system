// Draws the launcher's icons as PNG files, with no image library:
//   build/icon.png            the app icon (1024px; the builder makes .icns / .ico from it)
//   build/tray-<look>.png     the icon next to the clock, one per state (16px and @2x 32px)
//   public/icon.png           the icon in the window's top bar
// Run: npm run icons
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')

// ---------------------------------------------------------------- PNG

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (buf) => {
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type, data) => {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}
function png(size, rgba) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8 // bits per channel
  header[9] = 6 // RGBA
  const rows = Buffer.alloc(size * (size * 4 + 1))
  for (let y = 0; y < size; y++) rows.set(rgba.subarray(y * size * 4, (y + 1) * size * 4), y * (size * 4 + 1) + 1)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// ---------------------------------------------------------------- shapes (in a 0..1 box, y down)

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]
const len = (x, y) => Math.hypot(x, y)

/** Distance to a rounded square centred at .5,.5 (negative inside). */
const roundBox = (x, y, half, r) => {
  const qx = Math.abs(x - 0.5) - half + r
  const qy = Math.abs(y - 0.5) - half + r
  return len(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
}
/** Distance to a line from (ax,ay) to (bx,by), `w` thick, with round ends. */
const segment = (x, y, ax, ay, bx, by, w) => {
  const px = x - ax
  const py = y - ay
  const dx = bx - ax
  const dy = by - ay
  const h = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)))
  return len(px - dx * h, py - dy * h) - w
}
/** The power sign: a ring open at the top, and a bar through the gap. */
const power = (x, y, cx, cy, r, w) => {
  const px = x - cx
  const py = y - cy
  const angle = Math.atan2(px, -py) // 0 = straight up
  const gap = 0.62 // radians each side of the top
  let ring
  if (Math.abs(angle) > gap) ring = Math.abs(len(px, py) - r) - w
  else {
    // round ends where the ring opens
    const ex = Math.sin(gap) * r
    const ey = -Math.cos(gap) * r
    ring = len(Math.abs(px) - ex, py - ey) - w
  }
  const bar = segment(x, y, cx, cy - r * 1.18, cx, cy - r * 0.28, w)
  return Math.min(ring, bar)
}

/** Paints `layers` (each: a distance function and a colour per point) with 4×4 smoothing. */
function draw(size, layers) {
  const out = Buffer.alloc(size * size * 4)
  const n = 4
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (let sy = 0; sy < n; sy++) {
        for (let sx = 0; sx < n; sx++) {
          const x = (px + (sx + 0.5) / n) / size
          const y = (py + (sy + 0.5) / n) / size
          // the last layer that covers this point wins
          let colour = null
          for (const layer of layers) if (layer.shape(x, y) <= 0) colour = layer.colour(x, y)
          if (!colour) continue
          const [cr, cg, cb, ca = 1] = colour
          r += cr * ca
          g += cg * ca
          b += cb * ca
          a += ca
        }
      }
      const i = (py * size + px) * 4
      if (a > 0) {
        out[i] = Math.round(r / a)
        out[i + 1] = Math.round(g / a)
        out[i + 2] = Math.round(b / a)
      }
      out[i + 3] = Math.round((a / (n * n)) * 255)
    }
  }
  return out
}

const mix = (c1, c2, t) => c1.map((v, i) => v + (c2[i] - v) * t)
const WHITE = [255, 255, 255]

// ---------------------------------------------------------------- the icons

function appIcon(size) {
  const top = hex('#2563eb')
  const bottom = hex('#1e3a8a')
  return draw(size, [
    { shape: (x, y) => roundBox(x, y, 0.41, 0.09), colour: (x, y) => mix(top, bottom, y) },
    { shape: (x, y) => power(x, y, 0.5, 0.53, 0.2, 0.038), colour: () => WHITE },
  ])
}

const TRAY = { running: '#16a34a', starting: '#2563eb', problem: '#d97706', stopped: '#64748b' }

function trayIcon(size, colour) {
  const c = hex(colour)
  return draw(size, [
    { shape: (x, y) => len(x - 0.5, y - 0.5) - 0.47, colour: () => c },
    { shape: (x, y) => power(x, y, 0.5, 0.54, 0.22, size <= 16 ? 0.06 : 0.05), colour: () => WHITE },
  ])
}

const write = (file, size, pixels) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, png(size, pixels))
  console.log(path.relative(root, file))
}

write(path.join(root, 'build', 'icon.png'), 1024, appIcon(1024))
write(path.join(root, 'public', 'icon.png'), 128, appIcon(128))
for (const [look, colour] of Object.entries(TRAY)) {
  write(path.join(root, 'build', `tray-${look}.png`), 16, trayIcon(16, colour))
  write(path.join(root, 'build', `tray-${look}@2x.png`), 32, trayIcon(32, colour))
}
