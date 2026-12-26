/**
 * Grey skies and the painted sprites' shape: no sprite is seen more than
 * 1.3 to 1 off its painted proportions, a cloud near the horizon stays put
 * in the world as the camera turns and moves, the grey deck closes the sky
 * by weather, and fair weather has no deck.
 *
 *   npx tsx scripts/tests/cloud-deck.test.ts
 */
import { AIR_LOOK } from '../../app/engine/painterly/look/air'
import { WEATHER, WEATHERS } from '../../app/engine/weather/director'
import { cloudLayerFor } from '../../app/engine/sky/cloud-layer'
import { cloudNoiseTexels } from '../../app/engine/sky/cloud-noise'
import { CLOUD_SPRITES } from '../../app/engine/sky/cloud-atlas'
import { DECK_SCALES, cloudDeckFor, deckNoiseAt, deckNoiseQuantiles, newCloudDeck } from '../../app/engine/sky/cloud-deck'
import { PaintedCloudField, newPaintedCloudList, spriteCoordinates } from '../../app/engine/sky/painted-clouds'
import { WORLD } from '../../app/engine/geo'

let failed = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `  ${detail}` : ''}`)
}

type V = [number, number, number]
const norm = (v: readonly number[]): V => {
  const l = Math.hypot(...v)
  return [v[0]! / l, v[1]! / l, v[2]! / l]
}
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

const noise = cloudNoiseTexels()
const quantiles = deckNoiseQuantiles(noise)
const MOST_STRETCH = 1.3

// Each sprite's worst stretch as the eye sees it, over the views of a 1600 by 900 screen with a 60 degree vertical field of view: the ratio of the two axes of a texel's footprint in equal small angles round each ray, sampled every 25 pixels. The lens's own stretch toward the screen's edges is the same for clouds and land, so it is left out.
{
  const width = 1600
  const height = 900
  const tan = Math.tan(Math.PI / 6)
  const field = new PaintedCloudField(noise)
  const list = newPaintedCloudList()
  let worst = 1
  let worstAt = ''
  let drawn = 0
  for (const weather of ['clear', 'overcast', 'rain', 'snow', 'storm'] as const) {
    const layer = cloudLayerFor(WEATHER[weather], 1, WORLD.elevationOffset)
    const sets = weather === 'clear' ? [1, 0, 0] : [0, 0, 1]
    for (const eyeAbove of [1200, 2400]) {
      for (const pitch of [-10, 10, 35]) {
        for (const heading of [0, 2.1, 4.2]) {
          const p = (pitch * Math.PI) / 180
          const forward: V = [Math.cos(p) * Math.sin(heading), Math.sin(p), Math.cos(p) * Math.cos(heading)]
          const right = norm(cross(forward, [0, 1, 0]))
          const up = cross(right, forward)
          const eye: V = [0, eyeAbove - WORLD.elevationOffset, 0]
          const flat = Math.hypot(forward[0], forward[2])
          field.update({ x: eye[0], y: eye[1], z: eye[2], forwardX: forward[0] / flat, forwardZ: forward[2] / flat, halfFov: Math.atan((tan * width) / height) }, { x: 0, z: 0, evolve: 0 }, layer, [], { x: 1, z: 0 }, sets, list)
          const ray = (x: number, y: number): V => {
            const a = ((x - width / 2) / (height / 2)) * tan
            const b = (-(y - height / 2) / (height / 2)) * tan
            return norm([forward[0] + right[0] * a + up[0] * b, forward[1] + right[1] * a + up[1] * b, forward[2] + right[2] * a + up[2] * b])
          }
          const d0 = (o: number) => list.data[o + 3]!
          const d1 = (o: number) => list.data[o + 4]!
          for (let n = 0; n < list.count; n++) {
            const d = list.data
            const o = n * 8
            const toward: V = [d[o]! - eye[0], d[o + 1]! - eye[1], d[o + 2]! - eye[2]]
            const sprite = CLOUD_SPRITES[d[o + 5]!]!
            const at = (d: V) => spriteCoordinates(d, toward, d0(o), d1(o))
            let seen = false
            for (let y = 5; y < height; y += 25) {
              for (let x = 5; x < width; x += 25) {
                const r = ray(x, y)
                const c = at(r)
                if (!c || Math.abs(c[0]) > 0.95 || Math.abs(c[1]) > 0.95) continue
                const across = norm(cross(r, [0, 1, 0]))
                const upward = cross(across, r)
                const step = 1e-4
                const cx = at(norm([r[0] + across[0] * step, r[1] + across[1] * step, r[2] + across[2] * step]))!
                const cy = at(norm([r[0] + upward[0] * step, r[1] + upward[1] * step, r[2] + upward[2] * step]))!
                const ax = (cx[0] - c[0]) * sprite.width
                const ay = (cx[1] - c[1]) * sprite.height
                const bx = (cy[0] - c[0]) * sprite.width
                const by = (cy[1] - c[1]) * sprite.height
                const A = ax * ax + bx * bx
                const B = ax * ay + bx * by
                const C = ay * ay + by * by
                const m = (A + C) / 2
                const q = Math.sqrt(Math.max(m * m - (A * C - B * B), 0))
                const stretch = Math.sqrt((m + q) / Math.max(m - q, 1e-12))
                seen = true
                if (stretch > worst) {
                  worst = stretch
                  worstAt = `${weather}, eye ${eyeAbove} m, pitch ${pitch}, sprite ${d[o + 5]}`
                }
              }
            }
            if (seen) drawn++
          }
        }
      }
    }
  }
  check(`no sprite is seen stretched over ${MOST_STRETCH} to 1`, worst <= MOST_STRETCH, `worst ${worst.toFixed(2)} (${worstAt}), ${drawn} sprites seen`)
}

// A painted cloud near the horizon keeps its world position while the camera turns, pitches and moves 500 m.
{
  const field = new PaintedCloudField(noise)
  const list = newPaintedCloudList()
  const halfFov = Math.atan((Math.tan(Math.PI / 6) * 16) / 9)
  const eye: V = [0, 1200 - WORLD.elevationOffset, 0]
  const sprites = (at: V, heading: number) => {
    field.update({ x: at[0], y: at[1], z: at[2], forwardX: Math.sin(heading), forwardZ: Math.cos(heading), halfFov }, { x: 0, z: 0, evolve: 0 }, layer, [], { x: 1, z: 0 }, [0, 0, 1], list)
    const found = new Map<string, number[]>()
    for (let n = 0; n < list.count; n++) found.set(`${list.data[n * 8]},${list.data[n * 8 + 2]},${list.data[n * 8 + 5]}`, Array.from(list.data.subarray(n * 8, n * 8 + 8)))
    return found
  }
  // The world point a texel is drawn at: the eye's ray through it meets the sprite's plane there.
  const worldPoint = (from: V, s: number[], u: number, v: number): V | null => {
    const toward: V = [s[0]! - from[0], s[1]! - from[1], s[2]! - from[2]]
    const middle = norm(toward)
    const right = norm([-middle[2], 0, middle[0]])
    const up = cross(right, middle)
    const point: V = [s[0]! + right[0] * u * s[3]! + up[0] * v * s[4]!, s[1]! + right[1] * u * s[3]! + up[1] * v * s[4]!, s[2]! + right[2] * u * s[3]! + up[2] * v * s[4]!]
    const c = spriteCoordinates(norm([point[0] - from[0], point[1] - from[1], point[2] - from[2]]), toward, s[3]!, s[4]!)
    return c && Math.abs(c[0] - u) < 1e-6 && Math.abs(c[1] - v) < 1e-6 ? point : null
  }
  const layer = cloudLayerFor(WEATHER.overcast, 1, WORLD.elevationOffset)
  const before = sprites(eye, 0)
  // The lowest sprite in view, the one nearest the horizon.
  let horizon: [string, number[]] | null = null
  let lowest = Infinity
  for (const [key, s] of before) {
    const toward: V = [s[0]! - eye[0], s[1]! - eye[1], s[2]! - eye[2]]
    const up = Math.asin(norm(toward)[1])
    if (Math.abs(Math.atan2(toward[0], toward[2])) < 0.3 && up < lowest) {
      lowest = up
      horizon = [key, s]
    }
  }
  check('a painted sprite stands near the horizon ahead', horizon !== null && (lowest * 180) / Math.PI < 12, `${((lowest * 180) / Math.PI).toFixed(1)} degrees up`)
  if (horizon) {
    const [key, s] = horizon
    const texel = worldPoint(eye, s, 0.8, -0.4)!
    // The sprite list takes only the view's heading, and the mapping takes no view direction at all, so pitch cannot move a texel.
    let turned = 0
    for (const heading of [0.6, -0.5]) {
      const after = sprites(eye, heading).get(key)
      if (!after) { turned = Infinity; continue }
      const direction = norm([texel[0] - eye[0], texel[1] - eye[1], texel[2] - eye[2]])
      const c = spriteCoordinates(direction, [after[0]! - eye[0], after[1]! - eye[1], after[2]! - eye[2]], after[3]!, after[4]!)!
      turned = Math.max(turned, Math.hypot(c[0] - 0.8, c[1] + 0.4))
    }
    check('a horizon cloud keeps its texels as the camera yaws or pitches', turned < 1e-9, `moved ${turned.toExponential(1)} half sizes`)
    const moved: V = [eye[0] + 500, eye[1], eye[2]]
    const after = sprites(moved, 0).get(key)
    const there = after ? worldPoint(moved, after, 0.8, -0.4) : null
    const shift = there ? Math.hypot(there[0] - texel[0], there[1] - texel[1], there[2] - texel[2]) : Infinity
    // The sprite still faces the new eye, so it turns by the move's parallax angle; that turn is all the texel may move.
    check('a horizon cloud keeps its world position as the camera moves 500 m', shift < 0.04 * s[3]!, `texel moved ${shift.toFixed(0)} m on a sprite ${(s[3]! * 2).toFixed(0)} m wide, ${(Math.hypot(s[0]! - eye[0], s[2]! - eye[2]) / 1000).toFixed(1)} km away`)
  }
}

// No sprite is drawn wider round its middle than the cap allows.
{
  const field = new PaintedCloudField(noise)
  const list = newPaintedCloudList()
  let widest = 0
  for (const weather of WEATHERS) {
    const layer = cloudLayerFor(WEATHER[weather], 1, WORLD.elevationOffset)
    field.update({ x: 0, y: 1500 - WORLD.elevationOffset, z: 0, forwardX: 0, forwardZ: 1, halfFov: 0.8 }, { x: 0, z: 0, evolve: 0 }, layer, [], { x: 1, z: 0 }, [0.4, 0.2, 0.4], list)
    for (let n = 0; n < list.count; n++) widest = Math.max(widest, Math.acos(list.data[n * 8 + 7]!) / 1.05)
  }
  check('every sprite spans at most the widest angle round its middle', (widest * 180) / Math.PI <= AIR_LOOK.clouds.spriteMostAngle + 0.01, `${((widest * 180) / Math.PI).toFixed(1)} degrees, cap ${AIR_LOOK.clouds.spriteMostAngle}`)
}

// The deck's stand-in means are the noise channels' means.
{
  const sums = [0, 0, 0, 0]
  for (let i = 0; i < noise.length; i++) sums[i % 4]! += noise[i]! / 255
  const off = Math.max(...DECK_SCALES.map((s) => Math.abs(sums[s.channel]! / (noise.length / 4) - s.mean)))
  check('the deck replaces too-fine noise with its channel mean', off < 0.005, `off by ${off.toFixed(4)}`)
}

// Deck cover by weather, measured on the deck's own noise.
{
  const deck = newCloudDeck()
  const covered = (threshold: number): number => {
    let above = 0
    let all = 0
    for (let j = 0; j < 90; j++) {
      for (let i = 0; i < 90; i++) {
        all++
        if (deckNoiseAt(noise, i * 397 + 13, j * 311 + 7, 0) > threshold) above++
      }
    }
    return above / all
  }
  const of: Record<string, { cover: number; darkness: number; baseY: number; measured: number }> = {}
  for (const weather of WEATHERS) {
    const layer = cloudLayerFor(WEATHER[weather], 1, WORLD.elevationOffset)
    cloudDeckFor(WEATHER[weather], layer, quantiles, deck)
    of[weather] = { cover: deck.cover, darkness: deck.darkness, baseY: deck.baseY, measured: deck.cover > 0 ? covered(deck.threshold) : 0 }
  }
  const line = (w: string) => `${w} ${of[w]!.cover.toFixed(2)} (measured ${of[w]!.measured.toFixed(2)})`
  check('fair weather has no deck', of.clear!.cover === 0 && of.fog!.cover === 0, `${line('clear')}, ${line('fog')}`)
  check('overcast closes the sky, gaps rare', of.overcast!.cover >= 0.85 && of.overcast!.measured >= 0.85, line('overcast'))
  check('rain and snow close it further', of.rain!.cover > of.overcast!.cover && of.snow!.cover > of.overcast!.cover, `${line('rain')}, ${line('snow')}`)
  check('a storm deck is dark towering masses with a few small gaps', of.storm!.cover >= 0.92 && of.storm!.cover < 1, line('storm'))
  check('the measured cover matches the asked cover', WEATHERS.every((w) => Math.abs(of[w]!.measured - of[w]!.cover) < 0.05), WEATHERS.map(line).join(', '))
  check('rain hangs lower than overcast, and snow lower still', of.rain!.baseY < of.overcast!.baseY && of.snow!.baseY < of.overcast!.baseY, `overcast ${Math.round(of.overcast!.baseY)}, rain ${Math.round(of.rain!.baseY)}, snow ${Math.round(of.snow!.baseY)}`)
  check('darkness rises from snow to overcast to rain to storm', of.snow!.darkness < of.overcast!.darkness && of.overcast!.darkness < of.rain!.darkness && of.rain!.darkness < of.storm!.darkness, ['snow', 'overcast', 'rain', 'storm'].map((w) => `${w} ${of[w]!.darkness.toFixed(2)}`).join(', '))
}

if (failed > 0) {
  console.log(`\n${failed} check(s) failed`)
  process.exit(1)
}
console.log('\nall cloud deck checks pass')
