import { CanvasTexture, LinearMipmapLinearFilter, SRGBColorSpace, type Texture } from 'three'
import { palette } from '../../palette'
import { DECALS, HEIGHT, WIDTH, type DecalName } from '../../train/lettering'

/**
 * The part of the 2D canvas this file draws with. Named here because the
 * engine is also type-checked without the DOM types, for the Node tests.
 */
interface Pen {
  fillStyle: string
  strokeStyle: string
  lineWidth: number
  lineCap: string
  font: string
  textAlign: string
  textBaseline: string
  clearRect(x: number, y: number, w: number, h: number): void
  fillRect(x: number, y: number, w: number, h: number): void
  beginPath(): void
  closePath(): void
  moveTo(x: number, y: number): void
  lineTo(x: number, y: number): void
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void
  arc(x: number, y: number, r: number, a0: number, a1: number): void
  ellipse(x: number, y: number, rx: number, ry: number, rotation: number, a0: number, a1: number): void
  roundRect(x: number, y: number, w: number, h: number, r: number): void
  fill(): void
  stroke(): void
  clip(): void
  save(): void
  restore(): void
  fillText(text: string, x: number, y: number): void
  measureText(text: string): { width: number }
}

interface Sheet {
  width: number
  height: number
  getContext(kind: '2d'): Pen | null
}

export function createLetteringTexture(): Texture {
  const page = globalThis as unknown as { document: { createElement(tag: 'canvas'): Sheet } }
  const canvas = page.document.createElement('canvas')
  canvas.width = WIDTH
  canvas.height = HEIGHT
  const g = canvas.getContext('2d')!
  g.clearRect(0, 0, WIDTH, HEIGHT)
  const box = (name: DecalName) => {
    const [u0, v0, u1, v1] = DECALS[name]
    return { x: u0 * WIDTH, y: (1 - v1) * HEIGHT, w: (u1 - u0) * WIDTH, h: (v1 - v0) * HEIGHT }
  }
  const css = (hex: number) => `#${hex.toString(16).padStart(6, '0')}`
  const white = css(palette.liveryWhite)
  const yellow = css(palette.liveryYellow)
  const red = css(palette.rhbRed)
  const black = css(palette.armsBlack)
  const sans = '"Helvetica Neue", Helvetica, Arial, sans-serif'

  const wordmark = (name: DecalName, text: string) => {
    const r = box(name)
    const s = r.h * 0.78
    const x = r.x + 8
    const y = r.y + (r.h - s) / 2
    g.fillStyle = white
    g.beginPath()
    g.roundRect(x, y, s * 1.35, s, s * 0.14)
    g.fill()
    g.fillStyle = red
    g.font = `bold ${Math.round(s * 0.62)}px ${sans}`
    g.textBaseline = 'middle'
    g.textAlign = 'center'
    g.fillText('RhB', x + s * 0.675, y + s * 0.53)
    g.fillStyle = white
    g.textAlign = 'left'
    g.font = `italic bold ${Math.round(r.h * 0.62)}px ${sans}`
    g.fillText(text, x + s * 1.35 + r.h * 0.3, r.y + r.h * 0.54)
  }
  wordmark('rhb', 'Rhätische Bahn')
  wordmark('retica', 'Ferrovia retica')

  {
    const r = box('express')
    const cx = r.x + r.h * 0.55
    const cy = r.y + r.h * 0.5
    g.fillStyle = yellow
    g.beginPath()
    g.arc(cx, cy, r.h * 0.16, 0, Math.PI * 2)
    g.fill()
    g.strokeStyle = yellow
    g.lineWidth = r.h * 0.05
    g.lineCap = 'round'
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2
      g.beginPath()
      g.moveTo(cx + Math.cos(a) * r.h * 0.24, cy + Math.sin(a) * r.h * 0.24)
      g.lineTo(cx + Math.cos(a) * r.h * 0.38, cy + Math.sin(a) * r.h * 0.38)
      g.stroke()
    }
    g.fillStyle = white
    g.textAlign = 'left'
    g.textBaseline = 'middle'
    let size = r.h * 0.5
    g.font = `bold ${Math.round(size)}px ${sans}`
    const text = 'BERNINA EXPRESS'
    const room = r.w - r.h * 1.2 - 12
    const width = g.measureText(text).width
    if (width > room) {
      size *= room / width
      g.font = `bold ${Math.round(size)}px ${sans}`
    }
    g.fillText(text, r.x + r.h * 1.15, cy + r.h * 0.03)
  }

  {
    const r = box('number')
    g.fillStyle = white
    g.font = `bold ${Math.round(r.h * 0.7)}px ${sans}`
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillText('3506', r.x + r.w / 2, r.y + r.h / 2)
  }

  {
    const r = box('number56')
    g.fillStyle = white
    g.font = `bold ${Math.round(r.h * 0.7)}px ${sans}`
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillText('56', r.x + r.w / 2, r.y + r.h / 2)
  }

  {
    const r = box('arms')
    const x = r.x + r.w * 0.1
    const y = r.y + r.h * 0.05
    const w = r.w * 0.8
    const h = r.h * 0.9
    const shield = () => {
      g.beginPath()
      g.moveTo(x, y)
      g.lineTo(x + w, y)
      g.lineTo(x + w, y + h * 0.6)
      g.quadraticCurveTo(x + w, y + h, x + w / 2, y + h)
      g.quadraticCurveTo(x, y + h, x, y + h * 0.6)
      g.closePath()
    }
    g.save()
    shield()
    g.clip()
    g.fillStyle = white
    g.fillRect(x, y, w, h)
    g.fillStyle = black
    g.fillRect(x, y, w / 2, h / 2)
    g.fillStyle = css(palette.armsBlue)
    g.fillRect(x, y + h / 2, w / 2, h / 2)
    g.fillStyle = yellow
    g.fillRect(x + w * 0.2, y + h / 2, w * 0.1, h / 2)
    g.fillRect(x, y + h * 0.7, w / 2, h * 0.08)
    g.fillStyle = black
    g.beginPath()
    g.ellipse(x + w * 0.75, y + h * 0.45, w * 0.13, h * 0.2, 0, 0, Math.PI * 2)
    g.fill()
    g.restore()
    g.strokeStyle = css(palette.rock)
    g.lineWidth = 3
    shield()
    g.stroke()
  }

  for (const [name, text, colour] of [
    ['first', '1', yellow],
    ['second', '2', white],
  ] as const) {
    const r = box(name)
    g.fillStyle = colour
    g.font = `bold ${Math.round(r.h * 0.8)}px ${sans}`
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillText(text, r.x + r.w / 2, r.y + r.h * 0.55)
  }

  {
    const r = box('unesco')
    g.fillStyle = white
    g.font = `${Math.round(r.h * 0.42)}px ${sans}`
    g.textAlign = 'left'
    g.textBaseline = 'middle'
    g.fillText('UNESCO World Heritage', r.x + 6, r.y + r.h / 2)
  }

  const texture = new CanvasTexture(canvas as unknown as ConstructorParameters<typeof CanvasTexture>[0])
  texture.colorSpace = SRGBColorSpace
  texture.minFilter = LinearMipmapLinearFilter
  texture.anisotropy = 4
  // Mipmaps of premultiplied texels average the soft letter edges without a dark fringe.
  texture.premultiplyAlpha = true
  texture.needsUpdate = true
  return texture
}
