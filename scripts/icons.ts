/**
 * Draws the three icon concepts as SVG and exports every file a browser, iOS and Android ask for,
 * plus one preview sheet per concept.
 *
 * `npm run icons` writes `public-icons-options/<a|b|c>/` (not committed). The site serves the set in
 * `public/icons/`, which is concept A; switching is `cp -f public-icons-options/b/* public/icons/`
 * without `preview.png`.
 *
 * Each concept has two drawings. The favicon is drawn on a 32 unit grid so its shapes land on
 * whole pixels at 16 and 32 px; the app icon is a painted 512 unit scene.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp, { type OverlayOptions } from 'sharp'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const OUT = join(ROOT, 'public-icons-options')
const SHOTS = process.env.ICON_SHOTS_DIR ?? join(ROOT, 'renders')

// Loading screen and `app/engine/palette.ts`.
const C = {
  red: '#c8102e',
  redLight: '#e0314b',
  redDark: '#9a0c23',
  paper: '#f7f3ec',
  paperWarm: '#efe3cf',
  ink: '#1e2830',
  zenith: '#4f8fd8',
  horizon: '#cfe4f5',
  goldenHorizon: '#f4d19c',
  h1: '#aec3d9',
  h2: '#8ea5bd',
  h3: '#6c8297',
  snow: '#f2f4f7',
  snowShade: '#cddbef',
  meadow: '#8fb35a',
  forest: '#4f7a3a',
  stone: '#e4dac6',
  stoneShade: '#b3a58c',
  roof: '#bfc3c7',
  bogie: '#2b2b2b',
  glass: '#1a2530',
  litWindow: '#fae49b',
  nightZenith: '#0b2c53',
  nightHorizon: '#4c7283',
}

type Mode = 'light' | 'dark'

interface Concept {
  id: 'a' | 'b' | 'c'
  title: string
  /** The favicon body on a 32 unit grid, without the outer <svg>. */
  favicon(mode: Mode): string
  /** The app icon scene on a 512 unit grid, full bleed; keep the subject inside radius 205 of the centre. */
  scene(): string
  /** The subject alone in white on transparent, inside radius 150 of the centre. */
  monochrome(): string
}

function svg(viewBox: number, size: number, body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${viewBox} ${viewBox}">${body}</svg>`
}

/** The favicon file: light drawing by default, dark drawing when the browser UI is dark. */
function faviconFile(concept: Concept): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">` +
    `<style>.dark{display:none}@media (prefers-color-scheme:dark){.light{display:none}.dark{display:inline}}</style>` +
    `<g class="light">${concept.favicon('light')}</g><g class="dark">${concept.favicon('dark')}</g></svg>`
  )
}

// ---------------------------------------------------------------- shared drawing

/**
 * A Bernina Express set seen from the side, heading right: an Allegra railcar and two panorama
 * coaches. `x` is the tail, `y` the rail head, `scale` 1 makes the set 330 units long.
 */
function trainSide(x: number, y: number, scale: number, id: string): string {
  const s = scale
  const h = 40 * s
  const top = y - h - 6 * s
  const g = `<defs>
<linearGradient id="${id}-body" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e02a44"/><stop offset=".55" stop-color="${C.red}"/><stop offset="1" stop-color="${C.redDark}"/></linearGradient>
<linearGradient id="${id}-glass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f4f8fb"/><stop offset=".45" stop-color="#b9d3e8"/><stop offset="1" stop-color="#5f7f99"/></linearGradient>
</defs>`
  const cars: string[] = []
  const coach = (cx: number, len: number): string => {
    const w = len * s
    const r = 5 * s
    const band = `<rect x="${cx + 7 * s}" y="${top + 8 * s}" width="${w - 14 * s}" height="${15 * s}" rx="${3 * s}" fill="url(#${id}-glass)"/>`
    const mullions: string[] = []
    for (let m = cx + 7 * s + 17 * s; m < cx + w - 10 * s; m += 17 * s) {
      mullions.push(`<rect x="${m - 1.2 * s}" y="${top + 8 * s}" width="${2.4 * s}" height="${15 * s}" fill="${C.red}"/>`)
    }
    const door = `<rect x="${cx + w / 2 - 4 * s}" y="${top + 27 * s}" width="${8 * s}" height="${9 * s}" rx="${1 * s}" fill="${C.redDark}" opacity=".7"/>`
    return (
      `<rect x="${cx + 2 * s}" y="${top - 3 * s}" width="${w - 4 * s}" height="${8 * s}" rx="${4 * s}" fill="${C.roof}"/>` +
      `<rect x="${cx}" y="${top}" width="${w}" height="${h}" rx="${r}" fill="url(#${id}-body)"/>` +
      band + mullions.join('') + door +
      `<rect x="${cx}" y="${top + 30 * s}" width="${w}" height="${1.6 * s}" fill="#ffffff" opacity=".35"/>` +
      bogies(cx, w)
    )
  }
  const bogies = (cx: number, w: number): string => {
    const out: string[] = []
    out.push(`<rect x="${cx + 3 * s}" y="${y - 7 * s}" width="${w - 6 * s}" height="${4 * s}" fill="${C.bogie}"/>`)
    for (const bx of [cx + 16 * s, cx + w - 16 * s]) {
      out.push(`<rect x="${bx - 11 * s}" y="${y - 7 * s}" width="${22 * s}" height="${5 * s}" rx="${2 * s}" fill="${C.bogie}"/>`)
      for (const wx of [bx - 6 * s, bx + 6 * s]) {
        out.push(`<circle cx="${wx}" cy="${y - 3 * s}" r="${3.4 * s}" fill="#3a3a3a"/><circle cx="${wx}" cy="${y - 3 * s}" r="${1.2 * s}" fill="#8a8d90"/>`)
      }
    }
    return out.join('')
  }
  const locoLen = 118
  const gap = 5
  const coachLen = 100
  let cx = x
  cars.push(coach(cx, coachLen))
  cx += (coachLen + gap) * s
  cars.push(coach(cx, coachLen))
  cx += (coachLen + gap) * s
  // The railcar: a coach body with a raked nose, a dark windscreen and a pantograph.
  const w = locoLen * s
  const nose = `M${cx + 5 * s} ${top} H${cx + w - 22 * s} Q${cx + w - 8 * s} ${top} ${cx + w - 3 * s} ${top + 16 * s} L${cx + w} ${top + 30 * s} Q${cx + w} ${top + h} ${cx + w - 6 * s} ${top + h} H${cx + 5 * s} Q${cx} ${top + h} ${cx} ${top + h - 5 * s} V${top + 5 * s} Q${cx} ${top} ${cx + 5 * s} ${top} Z`
  const screen = `M${cx + w - 24 * s} ${top + 5 * s} H${cx + w - 12 * s} Q${cx + w - 6 * s} ${top + 7 * s} ${cx + w - 3.5 * s} ${top + 21 * s} H${cx + w - 24 * s} Z`
  const panto =
    `<path d="M${cx + 38 * s} ${top - 3 * s} L${cx + 50 * s} ${top - 17 * s} L${cx + 62 * s} ${top - 3 * s} M${cx + 42 * s} ${top - 18 * s} H${cx + 60 * s}" stroke="${C.ink}" stroke-width="${2 * s}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`
  const windows: string[] = []
  for (let wx = cx + 8 * s; wx < cx + w - 44 * s; wx += 19 * s) {
    windows.push(`<rect x="${wx}" y="${top + 8 * s}" width="${15 * s}" height="${13 * s}" rx="${2.5 * s}" fill="url(#${id}-glass)"/>`)
  }
  cars.push(
    panto +
      `<rect x="${cx + 2 * s}" y="${top - 3 * s}" width="${w - 30 * s}" height="${8 * s}" rx="${4 * s}" fill="${C.roof}"/>` +
      `<path d="${nose}" fill="url(#${id}-body)"/>` +
      `<path d="${screen}" fill="${C.glass}"/>` +
      `<path d="M${cx + w - 22 * s} ${top + 7 * s} L${cx + w - 16 * s} ${top + 7 * s} L${cx + w - 21 * s} ${top + 18 * s} Z" fill="#ffffff" opacity=".25"/>` +
      windows.join('') +
      `<rect x="${cx}" y="${top + 30 * s}" width="${w - 2 * s}" height="${1.6 * s}" fill="#ffffff" opacity=".35"/>` +
      `<circle cx="${cx + w - 5 * s}" cy="${top + 33 * s}" r="${2.4 * s}" fill="${C.litWindow}"/>` +
      bogies(cx, w),
  )
  return g + cars.join('')
}

/** A stone viaduct face: a deck over `arches` round arches, spring line `spring`, piers standing to `foot`. */
function viaductPath(x0: number, x1: number, deckTop: number, spring: number, foot: number, arches: number, pier: number): string {
  const span = (x1 - x0 - pier * (arches + 1)) / arches
  const r = span / 2
  let d = `M${x0} ${deckTop} H${x1} V${foot} H${x0} Z`
  for (let i = 0; i < arches; i++) {
    const left = x0 + pier + i * (span + pier)
    d += ` M${left} ${foot} V${spring} A${r} ${r} 0 0 1 ${left + span} ${spring} V${foot} Z`
  }
  return d
}

/** The shaded underside of each arch, drawn over the face. */
function archSoffits(x0: number, x1: number, spring: number, foot: number, arches: number, pier: number, depth: number, fill: string): string {
  const span = (x1 - x0 - pier * (arches + 1)) / arches
  const r = span / 2
  const out: string[] = []
  for (let i = 0; i < arches; i++) {
    const left = x0 + pier + i * (span + pier)
    out.push(
      `<path d="M${left} ${foot} V${spring} A${r} ${r} 0 0 1 ${left + span} ${spring} V${foot} H${left + span - depth} V${spring} A${r - depth} ${r - depth} 0 0 0 ${left + depth} ${spring} V${foot} Z" fill="${fill}"/>`,
    )
  }
  return out.join('')
}

function roundedMask(size: number, radius: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${radius}" fill="#fff"/></svg>`
}

// ---------------------------------------------------------------- A: the red train on the viaduct

const conceptA: Concept = {
  id: 'a',
  title: 'A  Viaduct: the red train crossing a stone viaduct under the peaks',
  favicon(mode) {
    const dark = mode === 'dark'
    const sky = dark ? [C.nightZenith, '#27506e'] : [C.zenith, C.horizon]
    const hill = dark ? '#3e5d77' : C.h2
    const snow = dark ? C.snowShade : '#ffffff'
    const stone = dark ? '#9aa3ad' : C.stone
    const ground = dark ? '#294634' : '#5f8f3e'
    const red = dark ? C.redLight : C.red
    const pane = dark ? C.litWindow : '#ffffff'
    return (
      `<defs><linearGradient id="fa-${mode}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky[0]}"/><stop offset="1" stop-color="${sky[1]}"/></linearGradient>` +
      `<clipPath id="fa-clip-${mode}"><rect width="32" height="32" rx="7"/></clipPath></defs>` +
      `<g clip-path="url(#fa-clip-${mode})">` +
      `<rect width="32" height="32" fill="url(#fa-${mode})"/>` +
      `<path d="M0 17 L9 7 L14 12 L20 5 L32 16 V32 H0 Z" fill="${hill}"/>` +
      `<path d="M20 5 L16.5 8.5 L18.5 8 L20 9.5 L21.5 8 L23.5 8.8 Z M9 7 L6.5 9.8 L8.5 9.3 L10.5 10 L11.2 9.2 Z" fill="${snow}"/>` +
      `<rect y="25" width="32" height="7" fill="${ground}"/>` +
      `<path d="M0 20 H32 V32 H0 Z M4 32 V27 A4 4 0 0 1 12 27 V32 Z M14 32 V27 A4 4 0 0 1 22 27 V32 Z M24 32 V27 A4 4 0 0 1 32 27 V32 Z" fill="${stone}" fill-rule="evenodd"/>` +
      `<path d="M3 20 V14.5 Q3 13 4.5 13 H24.5 Q27 13 28 15.5 L29 18.5 Q29.3 20 28 20 Z" fill="${red}"/>` +
      `<rect x="5" y="14.6" width="17" height="2.2" rx=".6" fill="${pane}"/>` +
      `<path d="M24 14.6 H25.6 Q26.8 15 27.3 16.8 H24 Z" fill="${dark ? C.litWindow : C.glass}"/>` +
      `</g>`
    )
  },
  scene() {
    const deck = 318
    return (
      `<defs>
<linearGradient id="a-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3f7fce"/><stop offset=".42" stop-color="#9cc3e6"/><stop offset=".7" stop-color="${C.goldenHorizon}"/></linearGradient>
<radialGradient id="a-sun" cx="370" cy="170" r="230" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff4d6" stop-opacity=".85"/><stop offset="1" stop-color="#fff4d6" stop-opacity="0"/></radialGradient>
<linearGradient id="a-far" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c3d3e3"/><stop offset="1" stop-color="${C.h1}"/></linearGradient>
<linearGradient id="a-mid" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.h2}"/><stop offset="1" stop-color="#7a92aa"/></linearGradient>
<linearGradient id="a-forest" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5d8a44"/><stop offset="1" stop-color="#3b6333"/></linearGradient>
<linearGradient id="a-meadow" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a6c765"/><stop offset="1" stop-color="#6f9a45"/></linearGradient>
<linearGradient id="a-stone" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f0e7d4"/><stop offset="1" stop-color="#c9bba1"/></linearGradient>
</defs>
<rect width="512" height="512" fill="url(#a-sky)"/>
<rect width="512" height="512" fill="url(#a-sun)"/>
<path d="M0 292 L58 246 L112 262 L178 196 L236 140 L292 196 L336 176 L398 226 L452 204 L512 236 V512 H0 Z" fill="url(#a-far)"/>
<path d="M236 140 L206 172 L222 168 L232 182 L246 168 L262 180 L270 172 L292 196 L276 172 Z M178 196 L162 214 L176 210 L186 216 L192 208 Z M452 204 L432 220 L446 218 L458 226 L470 214 Z" fill="${C.snow}"/>
<path d="M236 140 L262 180 L270 172 L292 196 L276 172 Z" fill="${C.snowShade}"/>
<path d="M0 334 L70 286 L140 302 L218 252 L292 296 L370 238 L436 272 L512 258 V512 H0 Z" fill="url(#a-mid)"/>
<path d="M370 238 L350 256 L364 254 L374 262 L386 252 L398 258 Z" fill="${C.snow}"/>
<path d="M370 238 L386 252 L398 258 Z" fill="${C.snowShade}"/>
<path d="M0 372 Q110 334 236 362 T512 344 V512 H0 Z" fill="url(#a-forest)"/>
${[40, 70, 100, 150, 420, 452, 486].map((tx, i) => `<path d="M${tx} ${356 + (i % 3) * 6} l-10 26 h20 Z" fill="#2f5530"/>`).join('')}
<path d="${viaductPath(24, 488, deck, 382, 486, 4, 34)}" fill="url(#a-stone)" fill-rule="evenodd"/>
${archSoffits(24, 488, 382, 486, 4, 34, 9, C.stoneShade)}
<rect x="18" y="${deck - 4}" width="476" height="10" rx="2" fill="#f6efe1"/>
<rect x="18" y="${deck + 6}" width="476" height="4" fill="${C.stoneShade}" opacity=".6"/>
<path d="M0 452 Q140 420 280 446 T512 436 V512 H0 Z" fill="url(#a-meadow)"/>
${[[70, 470], [120, 486], [360, 480], [430, 462]].map(([fx, fy]) => `<circle cx="${fx}" cy="${fy}" r="3" fill="#ffffff" opacity=".85"/>`).join('')}
${trainSide(66, deck - 4, 1.15, 'a-train')}`
    )
  },
  monochrome() {
    return (
      `<g fill="#fff">` +
      trainSideMono(141, 250) +
      `<path d="${viaductPath(126, 386, 258, 306, 360, 3, 24)}" fill-rule="evenodd"/>` +
      `</g>`
    )
  },
}

/** The railcar and a coach as flat shapes with their windows cut out; `x` is the tail, `y` the rail head. */
function trainSideMono(x: number, y: number): string {
  const top = y - 46
  const coach = `M${x} ${top + 5} Q${x} ${top} ${x + 5} ${top} H${x + 100} Q${x + 105} ${top} ${x + 105} ${top + 5} V${y} H${x} Z`
  const l = x + 113
  const loco = `M${l} ${top + 5} Q${l} ${top} ${l + 5} ${top} H${l + 92} Q${l + 108} ${top} ${l + 114} ${top + 20} L${l + 118} ${top + 36} Q${l + 118} ${y} ${l + 112} ${y} H${l} Z`
  const windows: string[] = []
  for (let wx = x + 9; wx < x + 96; wx += 23) windows.push(`M${wx} ${top + 10} h17 v14 h-17 Z`)
  for (let wx = l + 9; wx < l + 80; wx += 23) windows.push(`M${wx} ${top + 10} h17 v14 h-17 Z`)
  windows.push(`M${l + 88} ${top + 8} H${l + 100} Q${l + 106} ${top + 10} ${l + 109} ${top + 24} H${l + 88} Z`)
  return `<path d="${coach} ${loco} ${windows.join(' ')}" fill-rule="evenodd"/>`
}

// ---------------------------------------------------------------- B: the Brusio spiral

/** Point on an ellipse at `deg` degrees, 0 to the right, clockwise on screen. */
function ellipsePoint(cx: number, cy: number, rx: number, ry: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180
  return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)]
}

function ellipseArc(cx: number, cy: number, rx: number, ry: number, from: number, to: number): string {
  const [x0, y0] = ellipsePoint(cx, cy, rx, ry, from)
  const steps = Math.max(8, Math.ceil(Math.abs(to - from) / 4))
  let d = `M${x0.toFixed(1)} ${y0.toFixed(1)}`
  for (let i = 1; i <= steps; i++) {
    const [px, py] = ellipsePoint(cx, cy, rx, ry, from + ((to - from) * i) / steps)
    d += ` L${px.toFixed(1)} ${py.toFixed(1)}`
  }
  return d
}

/** Favicon loop: the line comes in from the left, climbs a full circle, crosses over itself and leaves to the right. */
const LOOP_IN = 'M2.5 27 C10 27 20 25 23 18 C26 11 22 4 16 4 C10 4 6 11 9 18'
const LOOP_OUT = 'M9 18 C12 25 22 27 29.5 27'

const conceptB: Concept = {
  id: 'b',
  title: 'B  Spiral: the Brusio circular viaduct, the line looping over itself',
  favicon(mode) {
    const dark = mode === 'dark'
    const bg = dark ? C.ink : C.paper
    const red = dark ? C.redLight : C.red
    return (
      `<rect width="32" height="32" rx="7" fill="${bg}"/>` +
      `<path d="${LOOP_IN}" fill="none" stroke="${red}" stroke-width="4.4" stroke-linecap="round"/>` +
      `<path d="${LOOP_OUT}" fill="none" stroke="${bg}" stroke-width="8"/>` +
      `<path d="${LOOP_OUT}" fill="none" stroke="${red}" stroke-width="4.4" stroke-linecap="round"/>`
    )
  },
  scene() {
    const cx = 256
    const cy = 238
    const rx = 168
    const ry = 112
    const wall = 44
    // Arches on the near half of the ring, where its outer face is seen.
    const arches: string[] = []
    for (let deg = 18; deg <= 162; deg += 18) {
      const [ax, ay] = ellipsePoint(cx, cy, rx + 16, ry + 16, deg)
      const w = 20 * (0.55 + 0.45 * Math.sin((deg * Math.PI) / 180))
      arches.push(
        `<path d="M${(ax - w / 2).toFixed(1)} ${(ay + wall - 2).toFixed(1)} V${(ay + 20).toFixed(1)} A${(w / 2).toFixed(1)} ${(w / 2).toFixed(1)} 0 0 1 ${(ax + w / 2).toFixed(1)} ${(ay + 20).toFixed(1)} V${(ay + wall - 2).toFixed(1)} Z" fill="#3c5a33"/>`,
      )
    }
    const outerNear = ellipseArc(cx, cy, rx + 18, ry + 18, 0, 180)
    const outerNearLow = ellipseArc(cx, cy + wall, rx + 18, ry + 18, 180, 0)
    const trees = [
      [70, 96, 22], [104, 70, 18], [440, 110, 24], [470, 150, 18], [60, 420, 26], [110, 470, 20], [452, 440, 24], [410, 486, 18], [30, 250, 18], [486, 300, 20],
    ]
    return (
      `<defs>
<radialGradient id="b-ground" cx="200" cy="140" r="520" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#b3d06e"/><stop offset=".6" stop-color="#86ad50"/><stop offset="1" stop-color="#557f3a"/></radialGradient>
<radialGradient id="b-field" cx="256" cy="230" r="150" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#c9dc86"/><stop offset="1" stop-color="#a3c465"/></radialGradient>
<linearGradient id="b-wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#eee4d0"/><stop offset="1" stop-color="#bfae90"/></linearGradient>
<radialGradient id="b-tree" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#6f9d4a"/><stop offset="1" stop-color="#2f5530"/></radialGradient>
</defs>
<rect width="512" height="512" fill="url(#b-ground)"/>
<path d="M-10 470 C120 410 190 380 236 356" stroke="#9c9380" stroke-width="30" fill="none"/>
<path d="M-10 470 C120 410 190 380 236 356" stroke="#6d6557" stroke-width="10" fill="none" stroke-dasharray="3 7"/>
<ellipse cx="${cx}" cy="${cy + wall + 26}" rx="${rx + 22}" ry="${ry + 18}" fill="#2f4a2a" opacity=".22"/>
<ellipse cx="${cx}" cy="${cy}" rx="${rx - 18}" ry="${ry - 18}" fill="url(#b-field)"/>
<path d="${outerNear} L${(cx - rx - 18).toFixed(1)} ${cy + wall} ${outerNearLow.replace(/^M/, 'L')} Z" fill="url(#b-wall)"/>
${arches.join('')}
<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="none" stroke="#f6efe1" stroke-width="36"/>
<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="none" stroke="#8c8173" stroke-width="14"/>
<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="none" stroke="#5e564b" stroke-width="10" stroke-dasharray="2 6"/>
<path d="M${cx + 120} ${cy - 80} C 380 90 430 40 530 -20" stroke="#9c9380" stroke-width="30" fill="none"/>
<path d="M${cx + 120} ${cy - 80} C 380 90 430 40 530 -20" stroke="#6d6557" stroke-width="10" fill="none" stroke-dasharray="3 7"/>
<path d="${ellipseArc(cx, cy, rx, ry, 30, 150)}" fill="none" stroke="${C.roof}" stroke-width="30" stroke-linecap="round"/>
<path d="${ellipseArc(cx, cy, rx, ry, 30, 150)}" fill="none" stroke="${C.red}" stroke-width="26" stroke-linecap="round" stroke-dasharray="78 5" transform="translate(0 4)"/>
<path d="${ellipseArc(cx, cy, rx, ry, 30, 150)}" fill="none" stroke="#b9d3e8" stroke-width="6" stroke-dasharray="11 4" transform="translate(0 2)"/>
<circle cx="${ellipsePoint(cx, cy, rx, ry, 30)[0].toFixed(1)}" cy="${(ellipsePoint(cx, cy, rx, ry, 30)[1] + 6).toFixed(1)}" r="3.5" fill="${C.litWindow}"/>
${trees.map(([tx, ty, tr]) => `<ellipse cx="${tx! + 4}" cy="${ty! + tr! * 0.8}" rx="${tr}" ry="${tr! * 0.45}" fill="#2f4a2a" opacity=".25"/><circle cx="${tx}" cy="${ty}" r="${tr}" fill="url(#b-tree)"/>`).join('')}
<circle cx="${cx - 40}" cy="${cy - 10}" r="9" fill="#ffffff" opacity=".7"/>
<path d="M${cx + 20} ${cy - 30} h26 v18 h-26 z" fill="${C.paper}"/><path d="M${cx + 17} ${cy - 30} l16 -12 l16 12 z" fill="#a0492d"/>`
    )
  },
  monochrome() {
    const t = 'translate(96 96) scale(10)'
    return (
      `<defs><mask id="b-mono"><rect width="512" height="512" fill="#fff"/><path d="${LOOP_OUT}" transform="${t}" fill="none" stroke="#000" stroke-width="8"/></mask></defs>` +
      `<path d="${LOOP_IN}" transform="${t}" fill="none" stroke="#fff" stroke-width="4.4" stroke-linecap="round" mask="url(#b-mono)"/>` +
      `<path d="${LOOP_OUT}" transform="${t}" fill="none" stroke="#fff" stroke-width="4.4" stroke-linecap="round"/>`
    )
  },
}

// ---------------------------------------------------------------- C: the peak and the line

/** The loading screen's height profile, St. Moritz to Tirano, as (share along, share of height). */
const PROFILE: [number, number][] = [
  [0, 0.3], [0.1, 0.3], [0.2, 0.26], [0.26, 0.18], [0.34, 0.1], [0.4, 0.087], [0.44, 0.13], [0.52, 0.27], [0.62, 0.45], [0.72, 0.65], [0.84, 0.68], [0.92, 0.82], [1, 0.93],
]

function profilePath(x0: number, x1: number, yTop: number, yBottom: number): string {
  return PROFILE.map(([u, v], i) => `${i ? 'L' : 'M'}${(x0 + (x1 - x0) * u).toFixed(1)} ${(yTop + (yBottom - yTop) * v).toFixed(1)}`).join(' ')
}

const conceptC: Concept = {
  id: 'c',
  title: 'C  Peak and line: Piz Bernina with the red height profile of the route',
  favicon(mode) {
    const dark = mode === 'dark'
    const bg = dark ? C.ink : C.paper
    const lit = dark ? C.h1 : C.h2
    const shade = dark ? C.h2 : C.h3
    const red = dark ? C.redLight : C.red
    return (
      `<rect width="32" height="32" rx="7" fill="${bg}"/>` +
      `<path d="M1 28 L15 3 L21 13 L23.5 10 L31 28 Z" fill="${lit}"/>` +
      `<path d="M15 3 L21 13 L23.5 10 L31 28 H16 L17.5 15 Z" fill="${shade}"/>` +
      `<path d="M15 3 L10.5 11 L13.5 10 L15.5 12 L17.5 10.3 L19.2 11 Z" fill="#ffffff"/>` +
      `<path d="M3 22 L9 21 L14 17.5 L18 18.5 L23 24.5 L29 26.5" fill="none" stroke="${bg}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>` +
      `<path d="M3 22 L9 21 L14 17.5 L18 18.5 L23 24.5 L29 26.5" fill="none" stroke="${red}" stroke-width="3.8" stroke-linecap="round" stroke-linejoin="round"/>`
    )
  },
  scene() {
    const line = profilePath(100, 410, 262, 392)
    const [sx, sy] = [100 + 310 * 0.4, 262 + 130 * 0.087]
    return (
      `<defs>
<linearGradient id="c-bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fbf8f2"/><stop offset="1" stop-color="${C.paperWarm}"/></linearGradient>
<radialGradient id="c-sun" cx="380" cy="120" r="200" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${C.goldenHorizon}" stop-opacity=".55"/><stop offset="1" stop-color="${C.goldenHorizon}" stop-opacity="0"/></radialGradient>
<linearGradient id="c-lit" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b9cde0"/><stop offset="1" stop-color="${C.h2}"/></linearGradient>
<linearGradient id="c-shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.h3}"/><stop offset="1" stop-color="#55697e"/></linearGradient>
<linearGradient id="c-haze" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.paperWarm}" stop-opacity="0"/><stop offset="1" stop-color="${C.paperWarm}" stop-opacity=".95"/></linearGradient>
</defs>
<rect width="512" height="512" fill="url(#c-bg)"/>
<rect width="512" height="512" fill="url(#c-sun)"/>
<path d="M40 380 L150 210 L196 262 L220 236 L260 290 L40 400 Z" fill="#cbd8e4"/>
<path d="M150 210 L128 244 L142 238 L152 248 L164 236 L174 240 Z" fill="${C.snow}"/>
<path d="M9 512 L236 104 L300 214 L336 170 L519 512 Z" fill="url(#c-lit)"/>
<path d="M236 104 L300 214 L336 170 L519 512 H242 L270 260 L248 176 Z" fill="url(#c-shade)"/>
<path d="M236 104 L204 162 L224 154 L238 170 L254 154 L268 162 Z" fill="#ffffff"/>
<path d="M236 104 L268 162 L254 154 L248 176 Z" fill="${C.snowShade}"/>
<path d="M336 170 L318 196 L330 192 L340 200 L350 190 Z" fill="#ffffff"/>
<path d="M336 170 L350 190 L340 200 Z" fill="${C.snowShade}"/>
<rect y="300" width="512" height="212" fill="url(#c-haze)"/>
<path d="${line}" fill="none" stroke="${C.paper}" stroke-width="40" stroke-linecap="round" stroke-linejoin="round"/>
<path d="${line}" fill="none" stroke="${C.red}" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"/>
<circle cx="${sx}" cy="${sy}" r="21" fill="${C.paper}"/>
<circle cx="${sx}" cy="${sy}" r="13" fill="${C.red}"/>
<circle cx="${sx}" cy="${sy}" r="5" fill="${C.litWindow}"/>`
    )
  },
  monochrome() {
    const line = 'M110 330 L200 318 L260 280 L300 292 L350 350 L402 372'
    return (
      `<defs><mask id="c-mono"><rect width="512" height="512" fill="#fff"/><path d="${line}" fill="none" stroke="#000" stroke-width="50" stroke-linecap="round" stroke-linejoin="round"/><path d="M214 206 L240 192 L258 208 L276 192 L300 206" fill="none" stroke="#000" stroke-width="12" stroke-linejoin="round" stroke-linecap="round"/></mask></defs>` +
      `<path d="M106 372 L256 140 L312 232 L338 200 L406 372 Z" fill="#fff" mask="url(#c-mono)"/>` +
      `<path d="${line}" fill="none" stroke="#fff" stroke-width="26" stroke-linecap="round" stroke-linejoin="round"/>`
    )
  },
}

// ---------------------------------------------------------------- export

async function png(svgText: string, size?: number): Promise<Buffer> {
  const image = sharp(Buffer.from(svgText), { density: 72 })
  return (size ? image.resize(size, size) : image).png({ compressionLevel: 9 }).toBuffer()
}

/** An .ico holding PNG images, which every browser since IE 11 reads. */
function ico(images: { size: number; data: Buffer }[]): Buffer {
  const header = Buffer.alloc(6 + 16 * images.length)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(images.length, 4)
  let offset = header.length
  images.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i
    header.writeUInt8(size >= 256 ? 0 : size, e)
    header.writeUInt8(size >= 256 ? 0 : size, e + 1)
    header.writeUInt8(0, e + 2)
    header.writeUInt8(0, e + 3)
    header.writeUInt16LE(1, e + 4)
    header.writeUInt16LE(32, e + 6)
    header.writeUInt32LE(data.length, e + 8)
    header.writeUInt32LE(offset, e + 12)
    offset += data.length
  })
  return Buffer.concat([header, ...images.map((image) => image.data)])
}

/** The "any" app icon: the scene in a rounded square with transparent corners and a small margin. */
function anyIcon(concept: Concept, size: number): string {
  const inset = 16
  const inner = 512 - inset * 2
  return svg(
    512,
    size,
    `<defs><clipPath id="any-clip"><rect x="${inset}" y="${inset}" width="${inner}" height="${inner}" rx="${inner * 0.22}"/></clipPath></defs>` +
      `<g clip-path="url(#any-clip)">${concept.scene()}</g>`,
  )
}

/** Full-bleed square: maskable icons and the iOS home screen, which crops its own corners. */
function bleedIcon(concept: Concept, size: number): string {
  return svg(512, size, concept.scene())
}

async function exportConcept(concept: Concept): Promise<void> {
  const dir = join(OUT, concept.id)
  mkdirSync(dir, { recursive: true })
  const favLight = (size: number) => svg(32, size, concept.favicon('light'))
  const favDark = (size: number) => svg(32, size, concept.favicon('dark'))

  writeFileSync(join(dir, 'favicon.svg'), faviconFile(concept))
  const ico16 = await png(favLight(16))
  const ico32 = await png(favLight(32))
  const ico48 = await png(favLight(48))
  writeFileSync(join(dir, 'favicon.ico'), ico([{ size: 16, data: ico16 }, { size: 32, data: ico32 }, { size: 48, data: ico48 }]))
  // iOS shows transparency as black, so the touch icon is always opaque.
  writeFileSync(join(dir, 'apple-touch-icon.png'), await sharp(await png(bleedIcon(concept, 180))).flatten({ background: C.paper }).png().toBuffer())
  writeFileSync(join(dir, 'pwa-192x192.png'), await png(anyIcon(concept, 192)))
  writeFileSync(join(dir, 'pwa-512x512.png'), await png(anyIcon(concept, 512)))
  writeFileSync(join(dir, 'maskable-512x512.png'), await png(bleedIcon(concept, 512)))
  const mono = svg(512, 512, concept.monochrome())
  writeFileSync(join(dir, 'monochrome-512x512.png'), await png(mono))

  const sheet = await previewSheet(concept, { favLight, favDark, mono })
  writeFileSync(join(dir, 'preview.png'), sheet)
  mkdirSync(SHOTS, { recursive: true })
  writeFileSync(join(SHOTS, `icon-option-${concept.id}.png`), sheet)
  console.log(`${concept.id}: ${dir}`)
}

interface Drawings {
  favLight: (size: number) => string
  favDark: (size: number) => string
  mono: string
}

/**
 * One sheet per concept: favicons at 16 and 32 px (and 16 px blown up 6 times, pixel for pixel),
 * the app icon at 64 and 192 px, on light and dark, then the maskable crop, the iOS icon and
 * the Android themed icon.
 */
async function previewSheet(concept: Concept, d: Drawings): Promise<Buffer> {
  const W = 1360
  const H = 880
  const layers: OverlayOptions[] = []
  const labels: string[] = []
  const label = (x: number, y: number, text: string, fill = C.ink, size = 15, weight = 600) =>
    labels.push(`<text x="${x}" y="${y}" font-family="DejaVu Sans, sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}">${text}</text>`)
  const put = async (input: Buffer, left: number, top: number) => layers.push({ input, left: Math.round(left), top: Math.round(top) })

  label(40, 52, concept.title, C.ink, 24, 700)
  const rows: { mode: Mode; y: number; bg: string; fg: string }[] = [
    { mode: 'light', y: 90, bg: C.paper, fg: C.ink },
    { mode: 'dark', y: 370, bg: '#14191e', fg: '#e8e4dc' },
  ]
  const panels: string[] = []
  for (const row of rows) {
    panels.push(`<rect x="24" y="${row.y}" width="${W - 48}" height="260" rx="16" fill="${row.bg}"/>`)
    const fav = row.mode === 'light' ? d.favLight : d.favDark
    label(48, row.y + 34, `${row.mode === 'light' ? 'Light' : 'Dark'} browser`, row.fg)
    // A browser tab at real size.
    panels.push(`<rect x="48" y="${row.y + 60}" width="230" height="36" rx="8" fill="${row.mode === 'light' ? '#ffffff' : '#2a3036'}"/>`)
    await put(await png(fav(16)), 60, row.y + 70)
    label(86, row.y + 83, 'Bernina', row.fg, 14, 400)
    label(48, row.y + 130, '16', row.fg, 13, 400)
    await put(await png(fav(16)), 48, row.y + 140)
    label(88, row.y + 130, '32', row.fg, 13, 400)
    await put(await png(fav(32)), 88, row.y + 140)
    label(150, row.y + 130, '16 at 6x', row.fg, 13, 400)
    await put(await sharp(await png(fav(16))).resize(96, 96, { kernel: 'nearest' }).png().toBuffer(), 150, row.y + 140)
    label(290, row.y + 34, 'App icon 64', row.fg)
    await put(await png(anyIcon(concept, 64)), 300, row.y + 52)
    label(420, row.y + 34, 'App icon 192', row.fg)
    await put(await png(anyIcon(concept, 192)), 420, row.y + 52)
  }
  const y3 = 650
  panels.push(`<rect x="24" y="${y3}" width="${W - 48}" height="210" rx="16" fill="#dfe6ec"/>`)
  label(48, y3 + 30, 'Maskable, circle crop 192', C.ink)
  const circle = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><circle cx="80" cy="80" r="80" fill="#fff"/></svg>`)
  const masked = await sharp(await png(bleedIcon(concept, 160))).composite([{ input: circle, blend: 'dest-in' }]).png().toBuffer()
  await put(masked, 60, y3 + 40)
  label(270, y3 + 30, 'Maskable, squircle', C.ink)
  const squircle = Buffer.from(roundedMask(160, 56))
  await put(await sharp(await png(bleedIcon(concept, 160))).composite([{ input: squircle, blend: 'dest-in' }]).png().toBuffer(), 280, y3 + 40)
  label(490, y3 + 30, 'iOS home screen 180', C.ink)
  await put(await sharp(await png(bleedIcon(concept, 160))).composite([{ input: Buffer.from(roundedMask(160, 36)), blend: 'dest-in' }]).png().toBuffer(), 500, y3 + 40)
  label(710, y3 + 30, 'Android themed (monochrome)', C.ink)
  const themed = async (bg: string, fg: string, left: number) => {
    const tint = await sharp(await png(d.mono, 160)).composite([{ input: { create: { width: 160, height: 160, channels: 4, background: fg } }, blend: 'in' }]).png().toBuffer()
    const disc = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><circle cx="80" cy="80" r="80" fill="${bg}"/></svg>`)
    const composed = await sharp(disc).composite([{ input: tint }]).png().toBuffer()
    await put(composed, left, y3 + 40)
  }
  await themed('#d7e3f4', '#1f3a5f', 720)
  await themed('#1f2a33', '#cfe0f3', 900)
  label(1100, y3 + 30, 'Safe zone', C.ink)
  const safe = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><circle cx="80" cy="80" r="64" fill="none" stroke="#ffffff" stroke-width="2" stroke-dasharray="5 4"/></svg>`,
  )
  await put(await sharp(await png(bleedIcon(concept, 160))).composite([{ input: safe }]).png().toBuffer(), 1110, y3 + 40)

  const base = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#eef0f2"/>${panels.join('')}${labels.join('')}</svg>`,
  )
  return sharp(base).composite(layers).png().toBuffer()
}

for (const concept of [conceptA, conceptB, conceptC]) await exportConcept(concept)
