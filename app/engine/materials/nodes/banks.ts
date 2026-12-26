/**
 * River banks and river stones. A bank strip is washed pebbles at the water,
 * bare soil under an overhang of grass, and meadow on top, with a ragged
 * outer edge cut on the ground so its seam with the terrain never shows as
 * a line. Stones are granite with moss in their vertex colours and a wet or
 * dry tone per instance.
 */
import type { Node } from 'three/webgpu'
import { GouacheMaterial } from './lib/gouache-light'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { Discard, Fn, If, abs, attribute, cameraPosition, float, floor, fract, fwidth, length, max, mix, normalWorld, positionLocal, positionWorld, smoothstep, step, vec2, vec3 } from 'three/tsl'
import { palette } from '../../palette'
import { BANK_FADE_FROM, BANK_FADE_TO } from '../../water/surface'
import { linear, waterHash } from './water'
import type { MaterialHandle } from './handle'
import { keepMotion } from './lib/motion'

/** Metres per vertex: height over the water, distance to the outer edge, lip height (negative along a slim stream), distance out from the water's edge. */
export const BANK_ATTRIBUTE = 'aBank'

/** Smooth value noise, 0 to 1. */
const bankNoise = Fn(([p]: [Node<'vec2'>]) => {
  const i = floor(p)
  const f0 = fract(p)
  const f = f0.mul(f0).mul(f0.mul(-2).add(3))
  const a = waterHash(i)
  const b = waterHash(i.add(vec2(1, 0)))
  const c = waterHash(i.add(vec2(0, 1)))
  const d = waterHash(i.add(vec2(1, 1)))
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y)
}).setLayout({ name: 'bankNoise', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] })

/** One pebble per cell of `size` metres: x is 1 inside it, y a tone per pebble. */
function pebbles(p: Node<'vec2'>, size: number): Node<'vec2'> {
  const q = p.div(size)
  const cell = floor(q)
  const centre = cell.add(0.5).add(vec2(waterHash(cell), waterHash(cell.add(7.1))).sub(0.5).mul(0.5))
  const r = waterHash(cell.add(3.7)).mul(0.2).add(0.28)
  const d = length(q.sub(centre).mul(vec2(1, 1.3)))
  return vec2(float(1).sub(smoothstep(r.sub(0.06), r, d)), waterHash(cell.add(11.3)))
}

export function createBankMaterial(frame: FrameUniforms): MaterialHandle<GouacheMaterial> {
  const material = new GouacheMaterial(frame)
  material.name = 'river-banks'
  // The rim lies on the terrain; pulled a little toward the camera it wins
  // the depth test there instead of flickering against it.
  material.polygonOffset = true
  material.polygonOffsetFactor = -1
  material.polygonOffsetUnits = -2
  const bank = attribute<'vec4'>(BANK_ATTRIBUTE, 'vec4')
  // Sunk under the water and the ground far away, so the draw distance ends without a dissolve.
  const sink = smoothstep(BANK_FADE_FROM, BANK_FADE_TO, length(cameraPosition.sub(positionLocal))).mul(bank.x.add(1.5))
  material.positionNode = positionLocal.sub(vec3(0, sink, 0))
  keepMotion(material)

  const stone = linear(palette.waterWetStone)
  const pebble = linear(palette.granite)
  const gravelTone = linear(palette.waterBed)
  const soilTone = linear(palette.soil)
  const grassTone = linear(palette.meadow)
  const moss = linear(palette.moss)
  const screeTone = linear(palette.scree)

  const surface = Fn(() => {
    const over = bank.x
    const toRim = bank.y
    const slimBank = step(bank.z, 0)
    const lip = max(abs(bank.z), 0.05)
    const w = positionWorld.xz
    const pix = max(fwidth(w.x), fwidth(w.y))
    const fine = float(1).sub(smoothstep(0.02, 0.1, pix))
    const coarse = float(1).sub(smoothstep(0.08, 0.3, pix))
    const wobble = bankNoise(w.mul(0.9)).sub(0.5)
    // Up the bank: 0 at the water, 1 at the top of the lip.
    const up = over.add(wobble.mul(0.12)).div(lip).clamp(0, 1.5)

    const big = pebbles(w, 0.42)
    // Pale washed pebbles, darker only where the water wets them.
    const gravel = gravelTone.mul(bankNoise(w.mul(2.3)).mul(0.3).add(0.78)).mul(mix(0.9, 1.1, bankNoise(w.mul(0.6))))
    // Pebbles as a few daubs of tone on the gravel, no small stones.
    const stones = mix(gravel, pebble.mul(big.y.mul(0.3).add(0.78)), big.x.mul(coarse).mul(0.7)).mul(mix(0.62, 1, smoothstep(0.02, 0.3, up)))
    const bareSoil = soilTone.mul(bankNoise(w.mul(1.4)).mul(0.16).add(0.74)).mul(mix(0.85, 1, smoothstep(0.2, 0.8, up)))
    let soil: Node<'vec3'> = mix(bareSoil, stone, float(1).sub(smoothstep(0.3, 0.8, up)).mul(0.3))
    let grass: Node<'vec3'> = mix(grassTone, moss, bankNoise(w.mul(0.35)).mul(0.25).add(0.15))

    const wet = float(1).sub(smoothstep(0.06, 0.22, up))
    // Grass hangs over the lip in ragged tongues, so the top of the bank has no straight edge.
    const tongues = bankNoise(w.mul(4.3)).sub(0.5).mul(0.7).add(bankNoise(w.mul(11)).sub(0.5).mul(0.35).mul(fine))
    const edge = up.add(wobble.mul(0.35)).add(tongues)
    const top = max(smoothstep(0.3, 0.55, edge), smoothstep(1.2, 2.2, bank.w.add(wobble)))
    // The overhang shades the face under it.
    soil = soil.mul(float(1).sub(smoothstep(0.12, 0.3, edge).mul(0.25).mul(float(1).sub(top))))
    const scree = screeTone.mul(bankNoise(w.mul(1.7)).mul(0.3).add(0.8))
    // A steep face of the strip is its drop to lower ground: grassed like the meadow round it, stony only in patches.
    grass = mix(grass, mix(scree, grass.mul(0.85), smoothstep(0.35, 0.6, bankNoise(w.mul(0.5)))), float(1).sub(smoothstep(0.72, 0.9, normalWorld.y)))
    // Pale stones from the water up to the grass; bare soil only in patches under the overhang.
    const stony = max(wet, float(1).sub(smoothstep(0.3, 0.8, up)).mul(0.85).mul(smoothstep(0.3, 0.5, bankNoise(w.mul(0.8)).add(0.2))))
    const wide = mix(mix(soil, stones, stony), grass, top)
    // A slim stream: a few centimetres of damp turf with pebbles in patches,
    // then the meadow turf the grass blades stand in.
    const fromWater = bank.w.add(wobble.mul(0.2)).add(tongues.mul(0.15))
    const turf = grass.mul(vec3(0.8, 0.83, 0.9))
    const damp = mix(turf.mul(vec3(0.72, 0.78, 0.8)), stones.mul(0.9), smoothstep(0.45, 0.7, bankNoise(w.mul(2.1))))
    const slimColour = mix(damp, turf, smoothstep(0, 0.16, fromWater))

    const rim = smoothstep(0.05, 1.3, toRim.add(wobble.mul(0.5)))
    const ragged = bankNoise(w.mul(2.7)).mul(0.5).add(mix(0.25, waterHash(floor(w.mul(5))).mul(0.5), fine))
    If(ragged.greaterThanEqual(rim), () => {
      Discard()
    })
    // Snow settles on the bank as on the meadow round it, but not on the wet stones at the water.
    const snow = smoothstep(0.35, 0.8, normalWorld.y).mul(max(frame.snowDust, frame.season.y)).mul(smoothstep(0.02, 0.2, bank.x))
    return mix(mix(wide, slimColour, slimBank), linear(palette.snow), snow)
  })

  material.colorNode = surface()
  // Wet stones at the water keep a soft highlight; soil and grass above are matte.
  material.surface.gloss = float(1).sub(smoothstep(0.02, 0.25, bank.x)).mul(0.5)
  return { material, dispose: () => material.dispose() }
}

export function createRiverStoneMaterial(frame: FrameUniforms): MaterialHandle<GouacheMaterial> {
  const material = new GouacheMaterial(frame)
  material.name = 'river-stones'
  // The instance colour is the stone's wet or dry granite; the vertex colour its moss.
  material.vertexColors = true
  return { material, dispose: () => material.dispose() }
}
