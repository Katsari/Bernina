/**
 * The near grass: tufts placed from their number and the viewer's position
 * alone, in nested square rings like a clipmap, standing on the ground map
 * that `foliage/grass-map.ts` writes. Mirrors `bladeTuft` and `grassAt`
 * there; the CPU spends nothing per frame on them.
 *
 * A compute pass (`createTuftField`) places every tuft once a frame and
 * keeps what all its vertices share: its foot, height, grass colour, gust
 * and flower. The blade material then reads that per vertex. Each tuft is
 * eight curved blades of two pieces, two flowering stalks with their seed
 * heads, and in flowering drifts a flower of the meadow's own species mix.
 */
import { Color, DoubleSide, StorageBufferAttribute, type ComputeNode, type Node, type UniformNode, type Vector3, type Vector4 } from 'three/webgpu'
import {
  Fn, If, Loop, Return, abs, attribute, cameraViewMatrix, cameraWorldMatrix, clamp, cos, distance, dot, exp2, float, floor, fract, instanceIndex,
  length, max, min, mix, normalize, positionGeometry, pow, select, sin, smoothstep, step, storage, uint, varying, vec2, vec3, vec4,
} from 'three/tsl'
import { WORLD } from '../../geo'
import { palette } from '../../palette'
import { BLADE_COLOUR, BLADES_PER_TUFT, DRY_STEPS, GRASS_CELL, GRASS_HEIGHT, GRASS_SLOTS, GRASS_SWAY, SEED_STALKS } from '../../foliage/grass-map'
import { ALPINE_FROM, ALPINE_MIX, HAY_MIX, PASTURE_FROM, PASTURE_MIX, WET_MIX } from '../../foliage/meadow-mix'
import { FLOWER_SPECIES, flowerLook } from '../../foliage/plants'
import { FLOWER_BAND } from '../../foliage/ground-rules'
import { PATTERN } from '../../foliage/plants/kit'
import { CAR_TRACK_STAMPS, type FrameUniforms } from '../../lighting/frame-uniforms'
import type { MaterialHandle } from './handle'
import { hash2 } from './lib/instances'
import { flowerEye, plantCover } from './lib/plant-patterns'
import { grassPush, windGust, windShow } from './lib/wind'
import { keepMotion } from './lib/motion'
import { GouacheMaterial } from './lib/gouache-light'
import { paintedMeadow } from './lib/meadow'
import { SURFACES_LOOK } from '../../painterly/look/surfaces'
import { lookNumbers } from './lib/look-uniforms'

const PAINT = lookNumbers(SURFACES_LOOK.foliage)

type Float = Node<'float'>
type Vec2 = Node<'vec2'>
type Vec3 = Node<'vec3'>

const TAU = Math.PI * 2
/** vec4s the tuft field keeps per tuft. */
export const TUFT_VEC4S = 6
/** `aBlade.w` of a flowering stalk's stem, `+ 0.5` for its head; the flower follows the stalks. */
const FIRST_STALK = BLADES_PER_TUFT
const FLOWER = BLADES_PER_TUFT + SEED_STALKS

export interface BladeInputs {
  frame: FrameUniforms
  /** The viewer's position, world metres. */
  eye: UniformNode<'vec3', Vector3>
  /** The ground map, one vec4 per texel in `texelIndex` order. The caller owns it. */
  map: StorageBufferAttribute
  /** x: ring 0 spacing, m; y: tufts per ring side; z: rings; w: outer radius, m. */
  grid: UniformNode<'vec4', Vector4>
  /** x: blade height, m; y: blade width, m; z: map texel, m; w: map texels per side. */
  blade: UniformNode<'vec4', Vector4>
  /** Blades each ring's tufts keep, rings 0 to 3. */
  keep: UniformNode<'vec4', Vector4>
  /** Radians per output pixel at screen centre, for thin-blade anti-aliasing. */
  pixel: UniformNode<'float', number>
  meadow: number
  forest: number
}

function linear(hex: number): Vec3 {
  const c = new Color(hex)
  return vec3(c.r, c.g, c.b)
}

function luma(c: Vec3): Float {
  return dot(c, vec3(0.3, 0.59, 0.11))
}

/** A palette colour over the meadow's luminance, so a tint keeps the ground's own light and dark. */
function overMeadowLuma(hex: number): Vec3 {
  const c = new Color(hex)
  const m = new Color(palette.meadow)
  const l = m.r * 0.3 + m.g * 0.59 + m.b * 0.11
  return vec3(c.r / l, c.g / l, c.b / l)
}

/** Floor modulo, as integer `&` masks behave on negative numbers. */
function wrap(v: Float, n: number): Float {
  return v.sub(floor(v.div(n)).mul(n))
}

/**
 * The meadow colour under a tuft, linear: the palette meadow broken up at
 * three noise scales, dry on sunny slopes, warmer low down, straw in autumn.
 */
function groundColour(input: BladeInputs, w: Vec3, n: Vec3, forest: Float, landDry: Float): Vec3 {
  const { frame } = input
  const read = (uv: Vec2) => frame.noise.sample(uv).level(float(0))
  const p = w.xz
  const elevation = w.y.add(WORLD.elevationOffset)
  const a = read(p.div(1600))
  const b = read(vec2(p.x.mul(0.8).add(p.y.mul(0.6)), p.y.mul(0.8).sub(p.x.mul(0.6))).div(2330).add(0.5))
  const tone = a.r.mul(0.55).add(b.g.mul(0.45)).sub(0.5)
  const c = mix(linear(input.meadow), linear(input.forest), forest).mul(vec3(1.5, 1.05, 0.2).mul(tone).add(1)).toVar()
  const south = dot(n.xz, vec2(-0.24, 0.97))
  const dry = smoothstep(0, 0.45, south).mul(smoothstep(0.7, 0.97, n.y)).mul(smoothstep(0.5, 0.66, a.g.mul(0.5).add(b.r.mul(0.5))))
  c.assign(mix(c, linear(palette.dryGrass).mul(tone.mul(0.4).add(0.95)), dry.mul(0.5)))
  const m1 = read(p.div(128))
  const m2 = read(vec2(p.x.mul(0.6).sub(p.y.mul(0.8)), p.x.mul(0.8).add(p.y.mul(0.6))).div(60))
  const mid = m1.b.mul(0.6).add(m2.a.mul(0.4))
  c.mulAssign(vec3(0.7, 0.55, 0.15).mul(mid.sub(0.5)).add(1))
  const open = float(1).sub(forest)
  const l = read(p.div(7000).add(0.13))
  const warmPatch = smoothstep(0.32, 0.68, l.r.mul(0.7).add(l.g.mul(0.3)))
  c.assign(mix(c, luma(c).mul(mix(overMeadowLuma(palette.meadowCool), overMeadowLuma(palette.meadowWarm), warmPatch)), open.mul(0.4)))
  c.mulAssign(vec3(0.24, 0.13, -0.1).mul(m1.r.mul(0.5).add(m1.g.mul(0.3)).add(m2.g.mul(0.2)).sub(0.5)).add(1))
  const warm = float(1).sub(smoothstep(900, 1500, elevation))
  c.assign(mix(c, luma(c).mul(overMeadowLuma(palette.meadowSouth)), warm.mul(0.55)))
  // Living blades are a richer green than the ground they stand on, which shows its dry litter and soil too.
  const living = linear(palette.grassBlade)
  c.assign(mix(c, living.mul(luma(c).div(luma(living))), open.mul(0.65)))
  // Dry alpine turf, where the land cover has it, is golden straw with a little green left in it.
  c.assign(mix(c, luma(c).mul(overMeadowLuma(palette.dryGrass)).mul(1.04), smoothstep(0.35, 0.8, landDry).mul(0.55)))
  // Pulled toward the painted meadow of the ground round it, keeping its own light and dark.
  const painted = paintedMeadow(w, dry.add(smoothstep(0.35, 0.8, landDry)).mul(0.6).add(tone.mul(0.5)))
  c.assign(mix(c, painted.mul(luma(c).div(luma(painted))), PAINT.grassPull))
  const tawny = smoothstep(0.4, 0.62, a.g.mul(0.45).add(b.b.mul(0.35)).add(mid.mul(0.2)).add(dry.mul(0.3)).add(smoothstep(1800, 2300, elevation).mul(0.15)))
  const autumn = mix(c.mul(vec3(1.16, 1, 0.7)), luma(c).mul(overMeadowLuma(palette.meadowTawny)), tawny)
  return mix(c, autumn, frame.season.x)
}

/**
 * The flower of a flowering drift: `u` 0 to 1 picks it from the species mix
 * of the meadow type, as `flowerAt` in `foliage/meadow-mix.ts` does.
 * @returns Its linear colour and its head pattern.
 */
function flowerOf(u: Float, elevation: Float, wet: Float): Node<'vec4'> {
  const pasture = smoothstep(PASTURE_FROM[0], PASTURE_FROM[1], elevation)
  const alpine = smoothstep(ALPINE_FROM[0], ALPINE_FROM[1], elevation)
  const dry = float(1).sub(wet)
  const shares = [
    [HAY_MIX, float(1).sub(pasture).mul(dry)],
    [PASTURE_MIX, pasture.mul(float(1).sub(alpine)).mul(dry)],
    [ALPINE_MIX, alpine.mul(dry)],
    [WET_MIX, wet],
  ] as const
  const weights = FLOWER_SPECIES.map((species) => shares.reduce<Float>((sum, [mixture, share]) => sum.add(share.mul(mixture[species] ?? 0)), float(0)))
  const total = weights.reduce<Float>((sum, w) => sum.add(w), float(0))
  const target = u.mul(total)
  const sums: Float[] = []
  weights.reduce<Float>((sum, w) => {
    const next = sum.add(w)
    sums.push(next)
    return next
  }, float(0))
  // From the last species back, so the first whose running sum passes the target is kept.
  let picked: Node<'vec4'> = vec4(linear(flowerLook(FLOWER_SPECIES[0]).colour), flowerLook(FLOWER_SPECIES[0]).pattern)
  for (let k = FLOWER_SPECIES.length - 1; k >= 0; k--) {
    const look = flowerLook(FLOWER_SPECIES[k]!)
    picked = select(target.lessThan(sums[k]!), vec4(linear(look.colour), look.pattern), picked)
  }
  return picked
}

/**
 * Lattice cells of a ring, `cells` by `cells`, nearest the ring's middle
 * first: the order `createTuftField` numbers the tufts in.
 */
export function nearFirst(cells: number, out: Uint32Array): void {
  const middle = (cells - 1) / 2
  const list = Array.from({ length: cells * cells }, (_, k) => k)
  const d = (k: number) => Math.hypot((k % cells) - middle, Math.floor(k / cells) - middle)
  list.sort((a, b) => d(a) - d(b) || a - b)
  out.set(list)
}

/** The GPU half of the near grass: every tuft's shared values, placed once a frame. */
export interface TuftField {
  /** `TUFT_VEC4S` vec4s per tuft. The field owns it; `dispose` releases the node only. */
  tufts: StorageBufferAttribute
  compute: ComputeNode
  capacity: number
}

/**
 * The tuft pass. Per tuft: foot x, y, z and height; grass colour and grass
 * share (-1 where nothing grows); three randoms and the gust; ground slope,
 * distance and blade spread; flower colour and pattern (-1 for none).
 */
export function createTuftField(input: BladeInputs, capacity: number, order: StorageBufferAttribute): TuftField {
  const { frame, eye, grid, blade } = input
  const tufts = new StorageBufferAttribute(new Float32Array(capacity * TUFT_VEC4S * 4), 4)
  const orderOf = storage(order, 'uint', order.count).toReadOnly()
  const out = storage(tufts, 'vec4', tufts.count)
  const map = storage(input.map, 'vec4', input.map.count).toReadOnly()

  /** A ground map texel for world texel (i, j); w is -1 when it holds another place. */
  const texel = (i: Float, j: Float) => {
    const slot = wrap(floor(i.div(GRASS_CELL)), GRASS_SLOTS).add(wrap(floor(j.div(GRASS_CELL)), GRASS_SLOTS).mul(GRASS_SLOTS))
    const index = slot.mul(GRASS_CELL * GRASS_CELL).add(wrap(j, GRASS_CELL).mul(GRASS_CELL)).add(wrap(i, GRASS_CELL))
    const t = map.element(index.toUint())
    const tag = wrap(i, 4096).add(wrap(j, 4096).mul(4096))
    return vec4(t.xyz, select(abs(t.w.sub(tag)).lessThan(0.5), t.w, float(-1)))
  }
  /** Height, density, forest flag and fringe; the map packs the last two and the dry share in one channel (`packForestSkirt`). */
  const decode = (t: Node<'vec4'>) => {
    const rest = t.z.sub(floor(t.z.div(4)).mul(4))
    const forest = step(1.99, rest)
    return vec4(t.x, t.y, forest, rest.sub(forest.mul(2)))
  }
  const dryOf = (t: Node<'vec4'>) => floor(t.z.div(4)).div(DRY_STEPS)

  const compute = Fn(() => {
    const id = float(instanceIndex)
    const n = grid.y
    const perRing = n.mul(n)
    If(instanceIndex.greaterThanEqual(uint(perRing.mul(grid.z))), () => {
      Return()
    })
    const base = instanceIndex.mul(TUFT_VEC4S)
    const ring = floor(id.div(perRing).add(0.001))
    // Tufts are numbered nearest the eye first, so the draw lays the near
    // grass down first and the depth test spares the hidden blades behind it.
    const k = float(orderOf.element(id.sub(ring.mul(perRing)).toUint()))
    const spacing = grid.x.mul(exp2(ring))
    const row = floor(k.div(n))
    const cell = floor(eye.xz.div(spacing)).sub(n.mul(0.5)).add(vec2(k.sub(row.mul(n)), row))
    const inner = floor(eye.xz.div(spacing.mul(0.5))).sub(n.mul(0.5))
    const twice = cell.mul(2)
    const covered = twice.x.greaterThanEqual(inner.x).and(twice.y.greaterThanEqual(inner.y)).and(twice.x.lessThan(inner.x.add(n))).and(twice.y.lessThan(inner.y.add(n)))
    const show = select(ring.greaterThan(0.5).and(covered), float(0), float(1))
    const fine = cell.mul(exp2(ring))
    // How many times the lattice point halves: it stays in every ring up to that one.
    const top = grid.z.sub(1)
    let order: Float = float(0)
    for (let o = 1; o <= 7; o++) {
      const step2 = 2 ** o
      order = order.add(select(wrap(fine.x, step2).equal(0).and(wrap(fine.y, step2).equal(0)), float(1), float(0)))
    }
    order = min(order, top)
    const ring0 = n.mul(0.5).sub(1).mul(grid.x)
    const radius = select(order.greaterThanEqual(top), grid.w, ring0.mul(exp2(order)))
    const h1 = hash2(fine)
    const h2 = hash2(fine.add(17.3))
    const h3 = hash2(fine.add(41.9))
    const centre = fine.add(0.5).add(vec2(h1, h2).sub(0.5).mul(0.8)).mul(grid.x)
    const dist = distance(centre, eye.xz)
    const live = show.mul(float(1).sub(smoothstep(radius.mul(0.7), radius.mul(0.97), dist)))
    If(live.lessThanEqual(0), () => {
      out.element(base.add(1)).assign(vec4(0, 0, 0, -1))
      Return()
    })
    const u = centre.div(blade.z).sub(0.5)
    const at = floor(u)
    const f = u.sub(at)
    const t00 = texel(at.x, at.y)
    const t10 = texel(at.x.add(1), at.y)
    const t01 = texel(at.x, at.y.add(1))
    const t11 = texel(at.x.add(1), at.y.add(1))
    const valid = step(0, min(min(t00.w, t10.w), min(t01.w, t11.w)))
    const ground = mix(mix(decode(t00), decode(t10), f.x), mix(decode(t01), decode(t11), f.x), f.y)
    const slope = vec2(mix(t10.x.sub(t00.x), t11.x.sub(t01.x), f.y), mix(t01.x.sub(t00.x), t11.x.sub(t10.x), f.x)).div(blade.z)
    const elevation = ground.x.add(WORLD.elevationOffset)
    const snowLine = frame.snowLineY.add(WORLD.elevationOffset)
    // The snowline wanders up to about 80 m, so blades stop well below it.
    const snow = smoothstep(snowLine.sub(110), snowLine.sub(70), elevation).add(smoothstep(0.3, 0.8, frame.snowDust)).add(frame.season.y)
    const density = max(ground.y, ground.w.mul(0.95)).mul(valid).mul(clamp(float(1).sub(snow), 0, 1))
    const up = normalize(vec3(slope.x.negate(), 1, slope.y.negate()))
    const dry = mix(mix(dryOf(t00), dryOf(t10), f.x), mix(dryOf(t01), dryOf(t11), f.x), f.y)
    // World-space 3x3 Voronoi clumps give nearby tufts shared lean, height, and subtle hue variation.
    const vorScaled = centre.div(1.15)
    const vorBase = floor(vorScaled)
    const vorFrac = fract(vorScaled)
    const bestD = float(9).toVar()
    const bestId = vorBase.toVar()
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        const cellV = vorBase.add(vec2(di, dj))
        const rx = hash2(cellV.add(vec2(11.3, 4.7)))
        const ry = hash2(cellV.add(vec2(29.1, 17.9)))
        const diff = vec2(di, dj).add(vec2(rx, ry)).sub(vorFrac)
        const d = dot(diff, diff)
        If(d.lessThan(bestD), () => {
          bestD.assign(d)
          bestId.assign(cellV)
        })
      }
    }
    const vorAngle = hash2(bestId.add(vec2(3.1, 7.7))).mul(TAU)
    const vorHeight = hash2(bestId.add(vec2(41.2, 13.5))).mul(0.32).add(0.84)
    const vorHue = hash2(bestId.add(vec2(19.7, 53.3))).sub(0.5)
    const colour = groundColour(input, vec3(centre.x, ground.x, centre.y), up, ground.z, dry).mul(vec3(0.09, 0.05, -0.07).mul(vorHue).add(1))
    const noise = (uv: Vec2) => frame.noise.sample(uv).level(float(0))
    // Clumps of taller grass; shorter turf on grazed pasture and high up; knee high in the valleys' hay meadows.
    const clump = smoothstep(0.58, 0.76, noise(centre.div(6).add(0.21)).r.mul(0.75).add(h3.mul(0.25)))
    const grazed = max(smoothstep(0.5, 0.64, noise(centre.div(170).add(0.63)).g).mul(float(1).sub(ground.z)), smoothstep(2350, 2650, elevation))
    const h = GRASS_HEIGHT
    const hay = float(1).sub(smoothstep(h.hayTop[0], h.hayTop[1], elevation)).mul(float(1).sub(grazed)).mul(float(1).sub(ground.z))
    const tall = blade.x.mul(mix(float(h.tuft[0]), float(h.tuft[1]), h1)).mul(vorHeight)
      .mul(clump.mul(h.clump - 1).add(1)).mul(grazed.mul(h.grazed - 1).add(1)).mul(hay.mul(h.hay - 1).add(1))
      .mul(smoothstep(0, 0.6, density).mul(0.55).add(0.45)).mul(float(1).sub(ground.z.mul(0.35)))
      .mul(smoothstep(3, 40, dist).mul(0.4).add(1)).mul(ground.w.mul(0.35).add(1))
    const gust = select(frame.windStrength.greaterThan(0), windGust(frame, centre), float(0))
    const spread = grid.x.mul(clamp(dist.div(ring0.mul(0.8)), 1, exp2(top)))
    // Flowers in loose drifts, more of them in the hay meadows, none in the forest or in autumn.
    // Pasture in flower (`inFlowerPasture` in `foliage/ground-rules.ts`) flowers over most of its ground.
    const band = smoothstep(FLOWER_BAND.from, FLOWER_BAND.from + FLOWER_BAND.edge, elevation).mul(float(1).sub(smoothstep(FLOWER_BAND.to - FLOWER_BAND.edge, FLOWER_BAND.to, elevation)))
    const summer = float(1).sub(frame.season.x).mul(float(1).sub(frame.season.y))
    const pasture = step(noise(centre.div(1520)).a, FLOWER_BAND.share).mul(step(noise(centre.div(331)).b.mul(0.6).add(0.2), summer.mul(band)))
    const drifts = noise(centre.div(14).add(0.37)).b
    const patch = mix(smoothstep(0.46, 0.6, drifts), smoothstep(0.3, 0.42, drifts), pasture)
    const flowering = step(float(0.66).sub(hay.mul(0.16)).sub(pasture.mul(0.3)), fract(h1.mul(31.7).add(h2.mul(7.3)))).mul(patch).mul(float(1).sub(frame.season.x))
      .mul(float(1).sub(ground.z)).mul(step(0.4, density)).mul(step(ring, 1.5))
    const drift = clamp(noise(centre.div(22).add(0.71)).g.sub(0.22).div(0.56).add(h3.sub(0.5).mul(0.18)), 0, 0.999)
    const flower = flowerOf(drift, elevation, smoothstep(0.3, 0.8, ground.w).mul(float(1).sub(ground.z)))

    // Drive Mode car body and wheel-track crush flattened once per tuft.
    const crushVec = vec2(0).toVar()
    const crushAmt = float(0).toVar()
    If(frame.carShadowPos.w.greaterThan(0.01), () => {
      const rel = centre.sub(frame.carShadowPos.xz)
      const sinY = frame.carShadowAxis.x
      const cosY = frame.carShadowAxis.y
      const fwd = rel.x.mul(sinY).add(rel.y.mul(cosY))
      const lat = rel.x.mul(cosY).sub(rel.y.mul(sinY))
      const q = max(abs(vec2(lat, fwd)).sub(vec2(0.85, 2.05)), vec2(0))
      const hit = float(1).sub(smoothstep(0.0, 0.55, length(q)))
      If(hit.greaterThan(0.01), () => {
        crushAmt.assign(max(crushAmt, hit.mul(0.92)))
        crushVec.addAssign(normalize(rel.add(vec2(1e-4, 0))).mul(hit))
      })
    })
    If(frame.carTracksOn.greaterThan(0.5), () => {
      Loop(CAR_TRACK_STAMPS, ({ i }) => {
        const st = frame.carTracks.element(i)
        If(st.z.greaterThan(0.01), () => {
          const dVec = centre.sub(st.xy)
          const d = length(dVec)
          const hit = float(1).sub(smoothstep(0.08, 0.36, d)).mul(st.z)
          If(hit.greaterThan(crushAmt), () => {
            crushAmt.assign(hit.mul(0.85))
            crushVec.assign(normalize(dVec.add(vec2(1e-4, 0))).mul(hit))
          })
        })
      })
    })

    out.element(base).assign(vec4(centre.x, ground.x.sub(0.05), centre.y, tall))
    out.element(base.add(1)).assign(vec4(colour, density))
    out.element(base.add(2)).assign(vec4(h1, h2, h3, gust))
    out.element(base.add(3)).assign(vec4(slope, dist, spread))
    out.element(base.add(4)).assign(vec4(flower.xyz, select(flowering.greaterThan(0.5), flower.w, float(-1))))
    out.element(base.add(5)).assign(vec4(cos(vorAngle), sin(vorAngle), crushVec.x, crushVec.y))
  })().compute(capacity)
  compute.setName('grass-tufts')
  return { tufts, compute, capacity }
}

export function createBladeMaterial(input: BladeInputs & { field: TuftField; part: 'blades' | 'heads' }): MaterialHandle<GouacheMaterial> {
  const { frame, eye, grid, blade, pixel } = input
  const material = new GouacheMaterial(frame)
  material.name = `foliage-grass-${input.part}`
  material.side = DoubleSide
  const field = storage(input.field.tufts, 'vec4', input.field.tufts.count).toReadOnly()
  const aBlade = attribute<'vec4'>('aBlade', 'vec4')
  const at = instanceIndex.mul(TUFT_VEC4S)
  const A = field.element(at)
  const B = field.element(at.add(1))
  const C = field.element(at.add(2))
  const D = field.element(at.add(3))
  const E = field.element(at.add(4))
  const F = field.element(at.add(5))

  const index = floor(aBlade.w)
  const isHead = step(0.25, fract(aBlade.w))
  const isStalk = step(FIRST_STALK - 0.5, index).mul(step(index, FLOWER - 0.5))
  const isFlower = step(FLOWER - 0.5, index)
  const isBlade = float(1).sub(isStalk).sub(isFlower)
  const n = grid.y
  const ring = floor(float(instanceIndex).div(n.mul(n)).add(0.001))
  const ringKeep = select(ring.lessThan(0.5), input.keep.x, select(ring.lessThan(1.5), input.keep.y, select(ring.lessThan(2.5), input.keep.z, input.keep.w)))
  const [h1, h2, h3] = [C.x, C.y, C.z]
  const seed = fract(aBlade.z.add(h1.mul(7.13)))
  const density = B.w
  // Blades by their share of the ground; stalks in the two inner rings where the grass is thick; the flower where the tuft flowers.
  const kept = select(isBlade.greaterThan(0.5), step(seed, density).mul(step(index.add(0.5), ringKeep)),
    select(isStalk.greaterThan(0.5), step(0.35, density).mul(step(ring, 1.5)).mul(step(0.3, fract(h2.mul(13.1).add(index.mul(0.37))))),
      step(0, E.w)))
  const turn = h3.mul(TAU)
  const offset = vec2(cos(turn).mul(aBlade.x).sub(sin(turn).mul(aBlade.y)), sin(turn).mul(aBlade.x).add(cos(turn).mul(aBlade.y))).mul(D.w)
  const foot = A.xz.add(offset)
  const footY = A.y.add(dot(D.xy, offset))
  const dist = D.z
  const clumpDir = F.xy
  const crushVec = F.zw.mul(1.35)
  const crushAmt = clamp(length(F.zw), 0, 1)
  const bladeTall = A.w.mul(mix(float(GRASS_HEIGHT.blade[0]), float(GRASS_HEIGHT.blade[1]), fract(seed.mul(13.7).add(h2))))
  const tall = select(isBlade.greaterThan(0.5), bladeTall, select(isStalk.greaterThan(0.5), max(A.w.mul(1.5), 0.2), max(A.w.mul(1.2), 0.2)))
    .mul(kept).mul(step(0, density)).mul(float(1).sub(step(0.5, ring).mul(isBlade).mul(step(positionGeometry.z, 0.5)))).toVar()

  // Turn blades toward the eye at glancing angles and enforce a screen-space width floor to stop subpixel shimmer.
  const toEye = normalize(eye.xz.sub(foot).add(vec2(1e-4, 0)))
  const yaw = fract(seed.mul(3.1).add(h3.mul(5.7))).mul(TAU)
  const naturalFace = normalize(mix(vec2(cos(yaw), sin(yaw)), clumpDir, 0.35).add(vec2(1e-3, 0)))
  const edgeOn = float(1).sub(abs(dot(naturalFace, toEye)))
  const face = normalize(mix(naturalFace, toEye, float(0.42).add(edgeOn.mul(0.45))).add(vec2(1e-3, 0)))
  const across = vec2(face.y.negate(), face.x)
  const baseWide = blade.y.mul(fract(seed.mul(7.9).add(h3)).mul(0.55).add(0.72)).mul(dist.mul(0.045).add(1)).mul(float(1).add(edgeOn.mul(0.32)))
  const minScreenWide = dist.mul(pixel).mul(1.45)
  const wide = max(baseWide, minScreenWide).mul(select(isBlade.greaterThan(0.5), float(1), float(0.14)))

  // A tuft's blades splay out from its middle while sharing their Voronoi clump's lean.
  const outward = normalize(offset.add(vec2(h1.sub(0.5), h2.sub(0.5)).mul(0.02)).add(vec2(1e-4, 0)))
  const splay = fract(seed.mul(5.3).add(index.mul(0.13))).sub(0.5).mul(1.4)
  const ownLean = vec2(outward.x.mul(cos(splay)).sub(outward.y.mul(sin(splay))), outward.x.mul(sin(splay)).add(outward.y.mul(cos(splay))))
  const leanDir = normalize(mix(ownLean, clumpDir, 0.42).add(vec2(1e-4, 0)))
  // Flowering stalks stand straighter than the blades.
  const lean = leanDir.mul(fract(seed.mul(9.1)).mul(0.24).add(0.14)).mul(select(isBlade.greaterThan(0.5), float(1), float(0.4)))
  // The wind only ever pushes downwind: a rest lean, long waves rolling
  // downwind with the gust drift, and the gusts' own swells, each smooth.
  const t = frame.time
  const dir = frame.windDirection
  const calm = windShow(frame.windStrength)
  const gust = C.w
  const wind = grassPush(frame, A.xz, gust, positionGeometry.y.mul(GRASS_SWAY.tipLag), h2)
  const push = wind.x
  const swell = wind.y
  const sideways = sin(dot(A.xz, vec2(dir.y.negate(), dir.x)).mul(0.13).add(t.mul(GRASS_SWAY.drift)).add(h1.mul(1.5))).mul(calm).mul(GRASS_SWAY.across)
  const nod = sin(t.mul(GRASS_SWAY.nod).add(h1.mul(TAU))).mul(calm).mul(0.03).mul(isStalk.add(isFlower))
  const sway = dir.mul(push.add(nod)).add(vec2(dir.y.negate(), dir.x).mul(sideways))
  // Past the first ring a blade is its top triangle alone, stretched to the ground, and its lower strip collapses.
  const outer = step(0.5, ring).mul(isBlade)
  const tipOnly = select(positionGeometry.z.greaterThan(0.5), clamp(positionGeometry.y.sub(0.7).div(0.3), 0, 1), float(0))
  const along = select(isHead.greaterThan(0.5), float(1), select(outer.greaterThan(0.5), tipOnly, positionGeometry.y))

  // Cubic Bezier curve from root to wind-and-crush bent tip.
  const totalTip = lean.add(sway).add(crushVec)
  const tipXZ = totalTip.mul(min(float(0.92).div(max(length(totalTip), 1e-4)), 1))
  const tipY = max(float(0.14), float(1).sub(dot(tipXZ, tipXZ).mul(0.48)).mul(float(1).sub(crushAmt.mul(0.72))))
  const u1 = float(1).sub(along)
  const b1 = u1.mul(u1).mul(along).mul(3)
  const b2 = u1.mul(along).mul(along).mul(3)
  const b3 = along.mul(along).mul(along)
  const bend = tipXZ.mul(b1.mul(0.16).add(b2.mul(0.58)).add(b3))
  const rise = b1.mul(0.36).add(b2.mul(0.74).mul(tipY.mul(0.35).add(0.65))).add(b3.mul(tipY))

  material.positionNode = Fn(() => {
    const placed = vec3(foot.x, footY, foot.y).add(vec3(bend.x, rise, bend.y).mul(tall)).toVar()
    If(isHead.greaterThan(0.5), () => {
      // A head faces the viewer about its stalk: a seed spike runs along the stalk, a flower sits across its top.
      const right = cameraWorldMatrix.mul(vec4(1, 0, 0, 0)).xyz
      const up = cameraWorldMatrix.mul(vec4(0, 1, 0, 0)).xyz
      const size = select(isFlower.greaterThan(0.5), float(0.034), float(0.008))
      const length_ = select(isFlower.greaterThan(0.5), float(0.034), tall.mul(0.12))
      placed.addAssign(right.mul(positionGeometry.x.mul(size)).add(up.mul(positionGeometry.y.mul(length_))))
    }).Else(() => {
      // A blade narrows smoothly toward its tip.
      const taper = float(1).sub(along.mul(along).mul(0.45))
      placed.addAssign(vec3(across.x, 0, across.y).mul(positionGeometry.x.mul(wide).mul(taper).mul(0.5)))
    })
    return select(tall.lessThan(0.005), vec3(foot.x, footY, foot.y), placed)
  })()
  keepMotion(material)

  const vAlong = varying(along)
  const vUp = varying(normalize(vec3(D.x.negate(), 1, D.y.negate())))
  const vHead = varying(vec4(positionGeometry.x.mul(0.5).add(0.5), positionGeometry.y, isHead.mul(select(isFlower.greaterThan(0.5), E.w, float(PATTERN.seed))), isFlower))
  const tone = fract(seed.mul(23.1)).mul(0.2).add(0.9)
  const grass = B.xyz
  // Far off, dark roots between the blades would read as speckle, so they lift toward the grass's own colour.
  const vRoot = varying(mix(grass.mul(BLADE_COLOUR.root).mul(tone), grass.mul(0.9), smoothstep(18, 42, dist)))
  const tip = grass.mul(vec3(...BLADE_COLOUR.tip)).mul(tone).add(vec3(...BLADE_COLOUR.tipAdd))
  // A pushed blade turns its paler face up, so the rolling waves read as lighter bands crossing the meadow.
  const sheen = windShow(gust).add(calm.mul(swell).mul(0.6))
  const gustTip = mix(tip, tip.mul(vec3(1.1, 1, 0.75)), frame.season.x.mul(0.6)).mul(vec3(0.13, 0.15, 0.1).mul(sheen).add(1))
  // Seed heads are straw or the purple-brown of alpine timothy; flowers take the drift's species.
  const seedColour = mix(linear(palette.grassSeed), linear(palette.grassSeedPurple), step(0.5, fract(h2.mul(5.1))))
  const vTip = varying(select(isFlower.greaterThan(0.5).and(isHead.greaterThan(0.5)), E.xyz, select(isStalk.greaterThan(0.5).and(isHead.greaterThan(0.5)), seedColour.mul(tone), gustTip)))

  const head = vHead.z
  if (input.part === 'heads') material.maskNode = plantCover(head, vec2(vHead.x, vHead.y), float(0)).greaterThan(0.5)
  material.colorNode = Fn(() => {
    const c = mix(vRoot, vTip, smoothstep(0, 1, pow(vAlong, 0.7))).toVar()
    If(head.greaterThan(0.5), () => {
      c.assign(vTip)
      If(head.equal(PATTERN.ray), () => {
        const white = smoothstep(0.35, 0.6, luma(c))
        c.assign(mix(c, mix(c.mul(vec3(0.72, 0.5, 0.25)), linear(palette.daisyEye), white), flowerEye(vec2(vHead.x, vHead.y))))
      })
    })
    return c
  })()
  // A blade takes the light of the ground it stands on, bent a little by its
  // own face and rounded across its width, so it shades softly instead of flat.
  const vAcross = varying(vec3(across.x, 0, across.y).mul(positionGeometry.x.mul(isBlade)))
  material.normalNode = normalize(cameraViewMatrix.mul(vec4(vUp.add(vAcross.mul(0.45)), 0)).xyz.add(cameraViewMatrix.mul(vec4(0, 0, 1, 0)).xyz.mul(0.15)))
  // Thin blades let light through, more toward their tips, so a meadow glows against a low sun.
  material.surface.translucency = vAlong.mul(0.8).add(0.2)
  return { material, dispose: () => material.dispose() }
}
