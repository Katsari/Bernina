// Run with `npm run test:water` (also part of `npm run test:shore`).
// The water optics, lake and river motion, and the node materials the WebGPU
// engine draws the water with.
import { readFileSync } from 'node:fs'
import { Color, DataTexture, DoubleSide, HalfFloatType, RGBAFormat } from 'three/webgpu'
import { palette } from '../../app/engine/palette'
import {
  advanceLakeDrift, createLakeDrift, LAKE_FINE_DRIFT, LAKE_GUST, lakeGust, lakeRippleFade, lakeRippleSize, lakeRippleSpeed, pawSpeed, riverEdgeAlpha,
  WATER_ABSORPTION, waterAbsorb, waterFresnel,
} from '../../app/engine/water/surface'
import { LAKE_MIRROR, MIRROR_GROWTH, mirrorEdgeFade, mirrorMarch, mirrorPoint, mirrorRay, mirrorTurnFade } from '../../app/engine/water/mirror'
import { channelSpeeds, FLOW_REF, flowCoordinates, riverFlowSpeed } from '../../app/engine/water/flow'
import { createBankMaterial, createRiverStoneMaterial } from '../../app/engine/materials/nodes/banks'
import { createWaterMaterial, createWaterUniforms } from '../../app/engine/materials/nodes/water'
import { createFrameUniforms } from '../../app/engine/lighting/frame-uniforms'
import { GouachePhysicalMaterial } from '../../app/engine/materials/nodes/lib/gouache-light'
import { fallSpeed } from '../../app/engine/materials/nodes/waterfalls'
import { WEATHER, windStrength } from '../../app/engine/weather/director'
import { bendAt } from '../../app/engine/water/rivers'
import {
  channelHeight, isSlim, riverHalfWidth, SLIM, slimBankReach, slimBankRise, STREAM_MAX_WIDTH, STREAM_MIN_WIDTH, WATERWAY,
  waterwayBank, waterwayDepth, waterwayLift,
} from '../../app/engine/water/river-width'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const fresnel = waterFresnel
check('fresnel straight down is F0 of water', Math.abs(fresnel(1) - 0.02) < 1e-6, fresnel(1).toFixed(4))
check('fresnel at grazing is 1', Math.abs(fresnel(0) - 1) < 1e-6, fresnel(0).toFixed(4))
let rising = true
let inRange = true
for (let c = 0; c <= 1; c += 0.01) {
  const f = fresnel(c)
  if (f < 0.02 - 1e-9 || f > 1 + 1e-9) inRange = false
  if (c > 0 && f > fresnel(c - 0.01) + 1e-9) rising = false
}
check('fresnel stays within 0.02 to 1', inRange)
check('fresnel grows toward grazing views', rising)
check('fresnel from 240 m over a lake 1 km off (13 degrees) mirrors about a third', fresnel(Math.sin((13 * Math.PI) / 180)) > 0.25 && fresnel(Math.sin((13 * Math.PI) / 180)) < 0.45, fresnel(Math.sin((13 * Math.PI) / 180)).toFixed(3))

const absorb = waterAbsorb
const shallow = new Color(palette.waterShallow)
const deep = new Color(palette.waterDeep)
const milky = new Color(palette.waterMilky)
function clearAt(depth: number): Color {
  const [r, g, b] = WATER_ABSORPTION.map((scale) => absorb(depth, scale)) as [number, number, number]
  return new Color(shallow.r + (deep.r - shallow.r) * r, shallow.g + (deep.g - shallow.g) * g, shallow.b + (deep.b - shallow.b) * b)
}
const luminance = (c: Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
let darker = true
let previous = Infinity
for (let d = 0; d <= 40; d += 0.5) {
  const l = luminance(clearAt(d))
  if (l > previous + 1e-9) darker = false
  previous = l
}
check('clear water is the shallow colour at the shore', clearAt(0).equals(shallow))
check('clear water darkens steadily with depth', darker)
check('clear water reaches the deep colour by 40 m', clearAt(40).r - deep.r < 0.01 && Math.abs(clearAt(40).b - deep.b) < 0.02, clearAt(40).getHexString())
const mid = [absorb(4, WATER_ABSORPTION[0]), absorb(4, WATER_ABSORPTION[1]), absorb(4, WATER_ABSORPTION[2])]
check('red is absorbed first, then green, then blue', mid[0]! > mid[1]! && mid[1]! > mid[2]!, mid.map((v) => v.toFixed(2)).join(' '))
const bianco = new Color().copy(milky).lerp(shallow, absorb(20, WATER_ABSORPTION[1]) * 0.35)
check('Lago Bianco stays milky turquoise when deep', bianco.g > bianco.r * 1.5 && bianco.b > bianco.r * 1.4 && luminance(bianco) > luminance(clearAt(20)) * 1.8, bianco.getHexString())

const xs: number[] = []
const zs: number[] = []
// Flowing east (+x) and turning toward north (-z), which is to its left.
for (let i = 0; i < 20; i++) {
  const a = (i / 19) * (Math.PI / 2)
  xs.push(100 * Math.sin(a))
  zs.push(-100 * (1 - Math.cos(a)))
}
check('a left turn throws foam on the right bank', bendAt(xs, zs, 10, 20) > 0.3, bendAt(xs, zs, 10, 20).toFixed(2))
check('a right turn throws it on the left bank', bendAt(xs, zs.map((z) => -z), 10, 20) < -0.3)
check('a straight reach has no bend', bendAt([0, 8, 16, 24, 32, 40, 48], [0, 0, 0, 0, 0, 0, 0], 3, 7) === 0)

// The lake reads the wind at mid afternoon, when the valley wind is strongest.
const lakeWind = {
  clear: windStrength(WEATHER.clear, 14, 0.5),
  rain: windStrength(WEATHER.rain, 14, 0.5),
  storm: windStrength(WEATHER.storm, 14, 1),
}
const ms = (v: number) => `${v.toFixed(2)} m/s`
const clearFine = lakeRippleSpeed(lakeWind.clear) * LAKE_FINE_DRIFT
check('clear: lake ripples creep at 0.2 to 0.5 m/s', lakeRippleSpeed(lakeWind.clear) >= 0.2 && clearFine <= 0.5,
  `wind ${lakeWind.clear.toFixed(2)}: ${ms(lakeRippleSpeed(lakeWind.clear))}, fine ${ms(clearFine)}, paws ${ms(pawSpeed(lakeWind.clear))}`)
check('clear: gust patches drift slowly, under 1 m/s', pawSpeed(lakeWind.clear) < 1)
check('rain wind: ripples under 0.8 m/s', lakeRippleSpeed(lakeWind.rain) * LAKE_FINE_DRIFT < 0.8,
  `wind ${lakeWind.rain.toFixed(2)}: ${ms(lakeRippleSpeed(lakeWind.rain))}, paws ${ms(pawSpeed(lakeWind.rain))}`)
check('storm: chop runs at 1 to 2 m/s', lakeRippleSpeed(lakeWind.storm) >= 1 && lakeRippleSpeed(lakeWind.storm) * LAKE_FINE_DRIFT <= 2,
  `wind ${lakeWind.storm.toFixed(2)}: ${ms(lakeRippleSpeed(lakeWind.storm))}, paws ${ms(pawSpeed(lakeWind.storm))}`)
check('storm ripples are over three times the size of calm ones', lakeRippleSize(WEATHER.storm.waves) > 3 * lakeRippleSize(WEATHER.clear.waves),
  `${lakeRippleSize(WEATHER.clear.waves).toFixed(3)} to ${lakeRippleSize(WEATHER.storm.waves).toFixed(3)}`)
check('valley river flows under 1 m/s', riverFlowSpeed(0) < 1, ms(riverFlowSpeed(0)))
check('steep stream flows at 2 to 3 m/s', riverFlowSpeed(1) >= 2 && riverFlowSpeed(1) <= 3, ms(riverFlowSpeed(1)))
// Every river pattern lives in the channel's own frame and moves through the
// flow coordinate at one rate; none is laid out in world axes projected on the
// flow direction, which tears in bends far from the world origin.
const waterSource = readFileSync('app/engine/materials/nodes/water.ts', 'utf8').replace(/\/\/.*$/gm, '')
const bankSource = readFileSync('app/engine/materials/nodes/banks.ts', 'utf8').replace(/\/\/.*$/gm, '')
const riverStart = waterSource.indexOf('function riverFrame(')
const lakeStart = waterSource.indexOf('const windDir')
const lakeEnd = waterSource.indexOf('const milkyTone')
if (riverStart < 0 || lakeStart < 0 || lakeEnd < 0) throw new Error('water material: lake and river pattern blocks not found')
const riverBody = waterSource.slice(riverStart)
const clocks = [...riverBody.matchAll(/time\.mul\(([A-Za-z_]+)\)/g)].map((m) => m[1])
check('river patterns move through the flow coordinate at one rate', clocks.length === 1 && clocks[0] === 'FLOW_REF', clocks.join(' '))
check('river patterns are in the channel frame, not world axes on the flow direction', !/dot\(p, (flow|side)\)/.test(waterSource))
// Screen-space noise and cut-outs crawl over the water as the view moves.
const screenSpace = /screenUV|screenCoordinate|viewportCoordinate|screenSize/
check('water: no screen-space dither or discard', !screenSpace.test(waterSource) && !/Discard/.test(waterSource))
check('river banks: the edge is cut on the ground, not by a screen-space dither', /Discard\(\)/.test(bankSource) && !screenSpace.test(bankSource))
check('water: no hard threshold on a noise pattern (it would sparkle)', !/[^h]step\([^;\n]*waterNoise/.test(waterSource))
{
  const frame = createFrameUniforms()
  const atlas = new DataTexture(new Uint16Array(4 * 4), 2, 2, RGBAFormat, HalfFloatType)
  const water = createWaterUniforms(atlas)
  const lake = createWaterMaterial(frame, water, 'lake')
  const river = createWaterMaterial(frame, water, 'river')
  const both = [lake.material, river.material]
  check('lakes and rivers blend at their edges and write depth', both.every((m) => m.transparent && m.depthWrite && m.opacityNode !== null))
  check('lakes and rivers are seen from under the surface too', both.every((m) => m.side === DoubleSide))
  check('water is lit by the gouache model, not as physically based glass', both.every((m) => m instanceof GouachePhysicalMaterial))
  check('the sky mirror and sparkles are the emissive node, over a flat painted surface', both.every((m) => m.emissiveNode !== null && m.normalNode !== null && m.roughnessNode === null))
  check('only rivers pull toward the camera over a coarse terrain level', river.material.polygonOffset && !lake.material.polygonOffset)
  check('lakes and rivers share one atlas texture', (water.atlas.value as unknown) === atlas)
  const bank = createBankMaterial(frame)
  const stone = createRiverStoneMaterial(frame)
  check('banks sink far away and cut their rim on the ground', bank.material.positionNode !== null && bank.material.colorNode !== null && bank.material.polygonOffset)
  check('river stones take moss from vertex colours', stone.material.vertexColors)
  for (const handle of [lake, river, bank, stone]) handle.dispose()
  atlas.dispose()
  frame.dispose()
}
{
  // A reach 12 m wide narrowing to 6 m over five sections, 8 m apart.
  const halves = Array.from({ length: 40 }, (_, i) => (i >= 18 && i < 23 ? 3 : 6))
  const steeps = new Array(40).fill(0.3)
  const along = halves.map((_, i) => i * 8)
  const speeds = channelSpeeds(halves, steeps)
  const flowU = flowCoordinates(along, speeds)
  const apparent = (i: number) => ((along[i + 1]! - along[i]!) * FLOW_REF) / (flowU[i + 1]! - flowU[i]!)
  check('rivers: the current speeds up in a narrows', speeds[20]! > speeds[5]! * 1.5, `${ms(speeds[5]!)} in the reach, ${ms(speeds[20]!)} in the narrows`)
  check('rivers: the pattern moves at the local current', Math.abs(apparent(5) - speeds[5]!) < 0.01 && Math.abs(apparent(20) - speeds[20]!) < 0.01, `${ms(apparent(5))}, ${ms(apparent(20))}`)
  check('rivers: no current over 5 m/s', Math.max(...speeds) <= 5, ms(Math.max(...speeds)))
}
// The lake patterns move by summed steps, never by the clock times a speed
// that changes with the wind, and the noise frame does not turn with the
// wind, which would swing the pattern round the world origin.
const lakeBody = waterSource.slice(lakeStart, lakeEnd)
check('lake ripples and gust patches do not scale the clock', /lakeDrift/.test(lakeBody) && !/\btime\b/.test(lakeBody) && !/windDirection/.test(lakeBody))
{
  const drift = createLakeDrift()
  const dt = 1 / 60
  let fastest = 0
  const before = new Float32Array(6)
  for (let i = 0; i < 30 * 60 * 60; i++) {
    const t = i * dt
    const turn = 0.8 + 0.25 * Math.sin(t * 0.05)
    const wind = 0.5 + 0.5 * Math.sin(t * 1.13)
    before.set(drift)
    advanceLakeDrift(drift, Math.cos(turn), Math.sin(turn), wind, dt)
    for (let k = 0; k < 6; k += 2) fastest = Math.max(fastest, Math.hypot(drift[k]! - before[k]!, drift[k + 1]! - before[k + 1]!) / dt)
  }
  check('lake patterns never outrun the storm gust patches', fastest <= pawSpeed(1) + 0.05, ms(fastest))
}
check('waterfall leaves the lip slowly and tops out under 10 m/s', fallSpeed(0) < 2 && fallSpeed(1000) <= 10,
  `${ms(fallSpeed(0))} at the lip, ${ms(fallSpeed(5))} at 5 m, ${ms(fallSpeed(50))} at 50 m`)

{
  // Slim streams lie in the meadow; everything wider keeps its river channel.
  check('slim streams: every stream is under the width threshold, every river over it',
    isSlim(STREAM_MIN_WIDTH / 2) && isSlim(STREAM_MAX_WIDTH / 2) && !isSlim(1.5) && !isSlim(riverHalfWidth(3000)))
  const widths = [0.6, 0.9, 1.2, 1.5, 1.8, 2.1, 2.4]
  const depths = widths.map((w) => waterwayDepth(WATERWAY.stream, w / 2))
  const rising = depths.every((d, i) => i === 0 || d > depths[i - 1]!)
  const inProportion = depths.every((d, i) => d / widths[i]! >= 0.1 && d / widths[i]! <= 0.25)
  // The terrain's cut at the centre line: deeper for a wider stream, the full depth from 1 m wide.
  const cuts = widths.map((w, i) => channelHeight(-w / 2, w / 2, depths[i]!, waterwayBank(WATERWAY.stream, w / 2)))
  const carved = cuts.every((c, i) => (i === 0 || c < cuts[i - 1]!) && (widths[i]! < 1 || Math.abs(c + depths[i]!) < 1e-9))
  const lifted = widths.every((w, i) => waterwayLift(w / 2, 0.3) === depths[i]!)
  check('slim streams: channel depth scales with width', rising && inProportion && carved && lifted,
    widths.map((w, i) => `${w} m: ${(depths[i]! * 100).toFixed(0)} cm`).join(', '))
  check('rivers: channel depth as before', Math.abs(waterwayDepth(WATERWAY.river, 2.5) - 0.28 * Math.pow(5, 0.47)) < 1e-9 && waterwayLift(2.5, 0.3) === 0.3)
  let gentle = true
  let steepest = 0
  let lipTop = 0
  for (const w of widths) {
    const half = w / 2
    const lip = waterwayBank(WATERWAY.stream, half)
    for (const under of [waterwayDepth(WATERWAY.stream, half), 0.3, 0.6]) {
      const reach = slimBankReach(half, under)
      let previous = slimBankRise(0, half, under)
      if (previous !== 0 || Math.abs(slimBankRise(reach, half, under) + under) > 1e-9) gentle = false
      for (let e = 0.05; e <= reach + 1e-9; e += 0.05) {
        const rise = slimBankRise(e, half, under)
        steepest = Math.max(steepest, Math.abs(rise - previous) / 0.05)
        lipTop = Math.max(lipTop, rise - lip)
        previous = rise
      }
    }
  }
  check('slim streams: the bank dips gently from a low lip, no cut', gentle && steepest < 0.25 && lipTop < 1e-9 && waterwayBank(WATERWAY.stream, 0.6) < 0.1,
    `steepest ${(Math.atan(steepest) * 180 / Math.PI).toFixed(0)} degrees, lip ${(waterwayBank(WATERWAY.stream, 0.5) * 100).toFixed(0)} cm over the water`)
  const edge = riverEdgeAlpha
  const from = [0, 0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.08, 0.1, 0.12, 0.15].find((d) => edge(d, 1, 0.005) > 0.05)!
  const to = [0.02, 0.04, 0.06, 0.08, 0.1, 0.12, 0.15, 0.2].find((d) => edge(d, 1, 0.005) > 0.95)!
  check('slim streams: the water fades out over its edge, no hard line', edge(0, 1, 0.005) === 0 && to - from >= 0.05 && edge(0.25, 1, 0.005) === 1,
    `from ${(from * 100).toFixed(0)} to ${(to * 100).toFixed(0)} cm in from the edge`)
  check('rivers: the water still fades over its last half metre', edge(0.25, 0, 0.005) < 0.8 && edge(0.55, 0, 0.005) === 1)
  check('slim streams: shallow enough to show the bed', SLIM.depth[0] + SLIM.depth[1] * STREAM_MAX_WIDTH < 0.25)
}

// A lake must not wear one even field of ripples to its far shore: ripples
// fade with distance and gather in drifting gust patches.
{
  const near = lakeRippleFade(20)
  const far = [300, 600, 2000].map(lakeRippleFade)
  check('lake ripples at 300 m and beyond keep at most a tenth of their near strength', near === 1 && far.every((f) => f <= 0.1 * near), far.map((f) => f.toFixed(3)).join(' '))
  // The shader's value noise (`waterHash`, `waterNoise`) in plain numbers.
  const fract = (x: number) => x - Math.floor(x)
  const hash = (x: number, y: number) => {
    let a = fract(x * 0.1031), b = fract(y * 0.1031), c = fract(x * 0.1031)
    const d = a * (b + 33.33) + b * (c + 33.33) + c * (a + 33.33)
    a += d; b += d; c += d
    return fract((a + b) * c)
  }
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10)
  const noise = (x: number, y: number) => {
    const ix = Math.floor(x), iy = Math.floor(y)
    const u = fade(x - ix), v = fade(y - iy)
    const a = hash(ix, iy), b = hash(ix + 1, iy), c = hash(ix, iy + 1), d = hash(ix + 1, iy + 1)
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
  }
  for (const wind of [0, 0.5, 1]) {
    const samples: number[] = []
    // Lej da Silvaplana is about 3.2 by 1.2 km; sample a lake that size every 20 m.
    for (let x = 0; x < 3200; x += 20) for (let z = 0; z < 1200; z += 20) samples.push(lakeGust(noise(x / LAKE_GUST.scale, z / LAKE_GUST.scale), wind))
    const rough = samples.filter((g) => g > 0.5).length / samples.length
    const calm = samples.filter((g) => g < 0.05).length / samples.length
    check(`gust patches cover part of the lake, not all of it or none (wind ${wind})`, rough > 0.08 && rough < 0.6 && calm > 0.3, `rough ${rough.toFixed(2)} calm ${calm.toFixed(2)}`)
  }
  const lakeBlock = waterSource.slice(waterSource.indexOf('const windDir'), waterSource.indexOf('const ceiling'))
  check('lake slope and mirror strokes use the distance fade and the gust mask', /LAKE_RIPPLE_FADE/.test(lakeBlock) && /lakeGust|LAKE_GUST/.test(lakeBlock) && /mul\(rippleFade\)/.test(lakeBlock) && /gust\.mul\(rippleFade\)/.test(lakeBlock))
  check('glitter is drawn in dabs, not along the mirror strokes', /fixedStrokes\([^)]*true\)/.test(lakeBlock) && !/smoothstep\([^)]*band\)/.test(lakeBlock))
}

// The lake mirror (`water/mirror.ts`, `render/passes/lake-reflection.ts`):
// the reflected ray, the march along it, and the fades that hide its seams.
{
  const near = (a: number, b: number, e = 1e-6) => Math.abs(a - b) < e
  const down: [number, number, number] = [0.6, -0.2, -Math.sqrt(1 - 0.36 - 0.04)]
  const up = mirrorRay(down)
  check('the mirrored ray keeps its heading and climbs as steeply as the view falls', near(up[0], down[0]) && near(up[2], down[2]) && near(up[1], 0.2) && near(Math.hypot(...up), 1))
  // An eye 10 m over water at 1800 m looks at a peak's mirror image: the ray
  // reflected where that sight line meets the water must pass through the peak.
  const eye: [number, number, number] = [0, 1810, 0]
  const peak: [number, number, number] = [800, 3100, -4200]
  const image = mirrorPoint(peak, 1800)
  const sight = image.map((c, k) => c - eye[k]!) as [number, number, number]
  const length = Math.hypot(...sight)
  const view = sight.map((c) => c / length) as [number, number, number]
  const toWater = (1800 - eye[1]) / view[1]
  const surface = view.map((c, k) => eye[k]! + c * toWater)
  const ray = mirrorRay(view)
  const along = (peak[1] - surface[1]!) / ray[1]
  const reached = ray.map((c, k) => surface[k]! + c * along)
  check('the ray reflected off level water reaches the point whose mirror image the eye sees', reached.every((c, k) => near(c, peak[k]!, 1e-6 * 5000)), reached.map((c) => c.toFixed(2)).join(' '))
  check('the march runs from near the water to the far peaks', near(mirrorMarch(0), LAKE_MIRROR.near) && near(mirrorMarch(LAKE_MIRROR.steps - 1), LAKE_MIRROR.far, 1e-6 * LAKE_MIRROR.far))
  check('each march step is under 60 % longer than the last, so the refine starts close', MIRROR_GROWTH > 1 && MIRROR_GROWTH < 1.6, MIRROR_GROWTH.toFixed(3))
  const edges = [mirrorEdgeFade(0, 0.5, 0.5, 0.8), mirrorEdgeFade(1, 0.5, 0.5, 0.8), mirrorEdgeFade(0.5, 0, 0.5, 0.8)]
  check('a ray that runs off a side or the top from mid-screen mirrors nothing there', edges.every((e) => e === 0), edges.join(' '))
  check('the mirror is whole inside the screen', mirrorEdgeFade(0.5, 0.5, 0.5, 0.8) === 1 && mirrorEdgeFade(0.2, 0.3, 0.2, 0.7) === 1)
  check('water at the screen side keeps its mirror when the ray runs straight up', mirrorEdgeFade(0.004, 0.4, 0.004, 0.8) === 1 && mirrorEdgeFade(0.996, 0.4, 0.996, 0.8) === 1)
  let rising = true
  let fromSide = true
  for (let k = 0; k < 40; k++) {
    const a = k * 0.005
    if (mirrorEdgeFade(0.5, a + 0.005, 0.5, 0.8) < mirrorEdgeFade(0.5, a, 0.5, 0.8)) rising = false
    if (mirrorEdgeFade(a + 0.005, 0.4, 0.3, 0.8) < mirrorEdgeFade(a, 0.4, 0.3, 0.8)) fromSide = false
  }
  check('the fade grows smoothly inward from the top and the sides, with no step', rising && fromSide && mirrorEdgeFade(0.5, LAKE_MIRROR.edge, 0.5, 0.8) < 1)
  check('a ray turning back past the eye mirrors nothing; one ahead mirrors fully', mirrorTurnFade(-0.5) === 0 && mirrorTurnFade(0) === 0 && mirrorTurnFade(0.5) === 1)
  const tint = LAKE_MIRROR.tint
  check('the mirrored scene is darker and a little cooler than the scene', tint.every((c) => c < 1) && tint[2] > tint[0])

  const pipelineSource = readFileSync('app/engine/render/pipeline.ts', 'utf8')
  const order = pipelineSource.slice(pipelineSource.indexOf('PASS_ORDER: '))
  check('the lakes mirror the resolved picture, before the motes and the tone map', order.indexOf('temporalResolvePass') < order.indexOf('lakeReflectionPass') && order.indexOf('lakeReflectionPass') < order.indexOf('motesPass'))
  const passSource = readFileSync('app/engine/render/passes/lake-reflection.ts', 'utf8')
  check('the pass runs the march, edge and turn fades from water/mirror.ts', /MIRROR_GROWTH/.test(passSource) && /LAKE_MIRROR\.edge/.test(passSource) && /sideFade/.test(passSource) && /LAKE_MIRROR\.top/.test(passSource) && /LAKE_MIRROR\.turnFrom/.test(passSource) && /LAKE_MIRROR\.hitSteps/.test(passSource))
  const lakeOnly = waterSource.slice(waterSource.indexOf('material.opacityNode'))
  check('only lakes mark the mirror, and milky Lago Bianco softens its mirror weight', /if \(!river\)[\s\S]*markLakeMirror/.test(lakeOnly) && /mirrorWeight/.test(lakeOnly))
}

if (failures > 0) {
  console.log(`${failures} failure(s)`)
  process.exit(1)
}
console.log('water: all checks passed')
