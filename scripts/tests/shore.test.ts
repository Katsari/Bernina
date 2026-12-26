/**
 * The margins are the width of the ramp that carries the ground through the waterline on the
 * 20 m height grid (`terrain/shore.ts`). Run with `npm run test:shore`.
 */
import { readFileSync } from 'node:fs'
import { toWorld, WORLD } from '../../app/engine/geo'
import { loadWorldData } from '../../app/engine/world-data'
import { InstancedMesh, Matrix4, Mesh, Quaternion, Vector3 } from 'three'
import { createFrameUniforms } from '../../app/engine/lighting/frame-uniforms'
import { RiverBanks } from '../../app/engine/systems/water/banks'
import { STONE_SHAPES } from '../../app/engine/systems/water/stones'
import { whiteWaterAt } from '../../app/engine/water/white-water'
import { layoutMist, MIST_FADE, MIST_MAX } from '../../app/engine/waterfalls/mist-layout'
import { ATLAS_METRES } from '../../app/engine/water/depth-atlas'
import { resnap, waterAt } from '../../app/engine/water/rivers'
import { WATERWAY, profileWidth, riverHalfWidth, riverProfiles, waterwayDepth } from '../../app/engine/water/river-width'
import { levelHeight } from '../../app/engine/terrain/heightfield'
import { LOD_STEPS } from '../../app/engine/terrain/chunk-build'
import { BANK_WIDTH, EDGE_KEEP } from '../../app/engine/terrain/shore'

const IN_MARGIN = 10
const OUT_MARGIN = 10
const RIVER_BAND_FROM = 12
const RIVER_BAND_TO = 40
const STEP = 4
/** Metres of water over the bed across the inner part of a river, so the two never meet in the depth buffer. */
const BED_CLEAR = 0.1

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(`public${path}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

const started = performance.now()
const data = await loadWorldData(fetchBytes)
const { field, atlas, shore } = data
const names = data.lakes.header.names

function quadIn(set: Set<number>, x: number, z: number): boolean {
  const i = Math.floor(field.pixelX(x))
  const j = Math.floor(field.pixelZ(z))
  for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
    if (set.has((j + b) * field.size + i + a)) return true
  }
  return false
}
const railway = (x: number, z: number) => quadIn(shore.fixed, x, z)

let worstIn = -Infinity
let worstOut = Infinity
let railSkipped = 0
let mouthSkipped = 0
let edgeSkipped = 0
const rows: string[] = []
for (let k = 0; k < atlas.rects.length; k++) {
  const r = atlas.rects[k]!
  let inside = -Infinity
  let outside = Infinity
  let inAt = ''
  let outAt = ''
  for (let z = r.z0; z <= r.z0 + (r.h - 1) * ATLAS_METRES; z += STEP) {
    for (let x = r.x0; x <= r.x0 + (r.w - 1) * ATLAS_METRES; x += STEP) {
      const d = atlas.shoreIn(k, x, z)
      const probeIn = d >= IN_MARGIN
      const probeOut = d <= -OUT_MARGIN && d >= -BANK_WIDTH && atlas.shoreSmooth(x, z).d <= 0
      if (!probeIn && !probeOut) continue
      // The edge of the heightfield keeps the DEM, to meet the far ring.
      const edge = field.half - (EDGE_KEEP + 2) * field.metresPerPixel
      if (Math.abs(x) > edge || Math.abs(z) > edge) {
        edgeSkipped++
        continue
      }
      if (railway(x, z)) {
        railSkipped++
        continue
      }
      if (quadIn(shore.channel, x, z)) {
        mouthSkipped++
        continue
      }
      const above = field.sampleHeight(x, z) - r.surface
      if (probeIn && above > inside) {
        inside = above
        inAt = `${x.toFixed(0)},${z.toFixed(0)}`
      }
      if (probeOut && above < outside) {
        outside = above
        outAt = `${x.toFixed(0)},${z.toFixed(0)}`
      }
    }
  }
  worstIn = Math.max(worstIn, inside)
  worstOut = Math.min(worstOut, outside)
  const bad = inside > -0.5 || outside < 0.2
  rows.push(
    `${bad ? 'FAIL' : 'ok  '} ${(names[r.lake] || `lake ${r.lake}`).slice(0, 34).padEnd(34)} inside max ${inside.toFixed(2).padStart(6)} m (${inAt})  bank min ${outside.toFixed(2).padStart(6)} m (${outAt})`,
  )
  if (bad) failures++
}
for (const row of rows) console.log(row)
check(`every lake: ground ${IN_MARGIN} m inside at least 0.5 m under the surface`, worstIn <= -0.5, `worst ${worstIn.toFixed(2)} m`)
check(`every lake: ground ${OUT_MARGIN} to ${BANK_WIDTH} m outside at least 0.2 m above`, worstOut >= 0.2, `worst ${worstOut.toFixed(2)} m`)
console.log(`     ${railSkipped} probes in railway quads and ${mouthSkipped} in river channels at a mouth left out, and ${edgeSkipped} at the edge of the map`)

// River banks are reported only: a ribbon covers 20 m quads shaped to its channel,
// so the bank starts up to 28 m past its edge.
for (const ribbon of data.ribbons) resnap(ribbon, field)
for (const kind of [WATERWAY.river, WATERWAY.stream]) {
  const label = kind === WATERWAY.river ? 'rivers' : 'streams'
  let under = -Infinity
  let underAt = ''
  let skipped = 0
  let roadSkipped = 0
  const bucket = { probes: 0, low: 0, worst: Infinity, at: '' }
  const overBed: number[] = []
  const perDepth: number[] = []
  for (const ribbon of data.ribbons) {
    if (ribbon.kind !== kind) continue
    const position = ribbon.geometry.getAttribute('position')
    const n = ribbon.widths.length
    for (let s = 0; s < n; s++) {
      if (ribbon.mouth[s]! > 0 || ribbon.joinRibbon[s]) continue
      const cx = ribbon.centres[s * 2]!
      const cz = ribbon.centres[s * 2 + 1]!
      const y = position.getY(s * 2)
      if (railway(cx, cz)) {
        skipped++
        continue
      }
      // Under a road bridge the water is held under the deck, and the ground
      // there is the road's embankment, so the river passes as through a culvert.
      if (!Number.isNaN(ribbon.ceiling[s]!)) {
        roadSkipped++
        continue
      }
      const c = field.sampleHeight(cx, cz) - y
      if (kind !== WATERWAY.river) {
        overBed.push(-c)
        perDepth.push(-c / waterwayDepth(kind, ribbon.widths[s]! / 2))
      }
      if (c > under) {
        under = c
        underAt = `${cx.toFixed(0)},${cz.toFixed(0)}`
      }
      if (kind !== WATERWAY.river) continue
      const half = ribbon.widths[s]! / 2
      const ux = (ribbon.ground[s * 4]! - cx) / half
      const uz = (ribbon.ground[s * 4 + 1]! - cz) / half
      for (const side of [-1, 1]) {
        for (let past = RIVER_BAND_FROM; past <= RIVER_BAND_TO; past += STEP) {
          const x = cx + ux * (half + past) * side
          const z = cz + uz * (half + past) * side
          // Quads the ribbon covers are its channel; past them is the bank.
          if (railway(x, z) || quadIn(shore.channel, x, z) || atlas.shoreSmooth(x, z).d > -OUT_MARGIN) continue
          let nearer = false
          for (let q = Math.max(0, s - 12); q < Math.min(n, s + 12) && !nearer; q++) {
            if (q !== s && Math.hypot(ribbon.centres[q * 2]! - x, ribbon.centres[q * 2 + 1]! - z) < half + past - 1) nearer = true
          }
          if (nearer) continue
          const h = field.sampleHeight(x, z) - y
          bucket.probes++
          if (h < 0.2) bucket.low++
          if (h < bucket.worst) {
            bucket.worst = h
            bucket.at = `${x.toFixed(0)},${z.toFixed(0)}`
          }
        }
      }
    }
  }
  // A slim stream lies its own depth, 17 to 20 cm, over its ground.
  check(`${label}: ground under the centre is under the water`, under <= (kind === WATERWAY.river ? -0.2 : -0.15), `worst ${under.toFixed(2)} m (${underAt}), ${skipped} railway and ${roadSkipped} road bridge sections left out`)
  if (kind !== WATERWAY.river) {
    overBed.sort((a, b) => a - b)
    perDepth.sort((a, b) => a - b)
    const median = perDepth[Math.floor(perDepth.length / 2)]!
    const deep = overBed[Math.floor(overBed.length * 0.9)]!
    check('streams: water over the channel ground scales with the width, no trench', median >= 0.95 && median <= 1.8 && deep <= 0.5,
      `median ${median.toFixed(2)} times the depth for the width, 90 % under ${deep.toFixed(2)} m`)
  }
  if (kind === WATERWAY.river) {
    const b = bucket
    console.log(
      `info rivers: banks ${RIVER_BAND_FROM} to ${RIVER_BAND_TO} m past the edge 0.2 m over the water at ${b.probes - b.low} of ${b.probes} probes (${((100 * (b.probes - b.low)) / Math.max(b.probes, 1)).toFixed(1)} %), worst ${b.worst.toFixed(2)} m (${b.at})`,
    )
  }
}

// Drawn widths against the OSM water=river areas (`scripts/vectors.py` measures them). Bridges,
// mouths, confluences and river ends are left out; narrowing beside roads and houses counts.
{
  const packed = data.rivers!
  const profiles = riverProfiles(packed)
  const coords = packed.metres('coords')
  const offsets = packed.raw.offsets as Int32Array
  const groups = new Map<string, { real: number[]; drawn: number[]; before: number[] }>()
  for (let p = 0; p + 1 < offsets.length; p++) {
    if (packed.header.waterways?.[p] !== WATERWAY.river || !profiles.offsets) continue
    const samples = profiles.offsets[p + 1]! - profiles.offsets[p]!
    if (samples <= 0) continue
    const group = packed.header.names[p]!.replace(/^(Torrente|Fiume) /, '').replace('En / Inn', 'Inn')
    let along = 0
    let k = 0
    for (let v = offsets[p]!; v + 1 < offsets[p + 1]! && k < samples; v++) {
      const x0 = coords[v * 2]!
      const z0 = coords[v * 2 + 1]!
      const len = Math.hypot(coords[v * 2 + 2]! - x0, coords[v * 2 + 3]! - z0)
      for (; k < samples && k * profiles.step <= along + len; k++) {
        const t = len > 0 ? (k * profiles.step - along) / len : 0
        const x = x0 + (coords[v * 2 + 2]! - x0) * t
        const z = z0 + (coords[v * 2 + 3]! - z0) * t
        const real = profileWidth(profiles, p, k * profiles.step)
        if (real <= 0) continue
        const wet = waterAt(data.ribbons, x, z, 0)
        if (!wet || wet.ribbon.kind !== WATERWAY.river || railway(x, z)) continue
        const r = wet.ribbon
        const s = wet.section
        if (r.mouth[s]! > 0 || r.joinRibbon[s] || !Number.isNaN(r.ceiling[s]!) || !r.next[s] || (s > 0 && !r.next[s - 1])) continue
        const drawn = r.widths[s]!
        let g = groups.get(group)
        if (!g) groups.set(group, (g = { real: [], drawn: [], before: [] }))
        g.real.push(real)
        g.drawn.push(drawn)
        g.before.push(Math.min(2 * riverHalfWidth(field.sampleHeight(x, z) + WORLD.elevationOffset), packed.header.widths?.[p] || Infinity))
      }
      along += len
    }
  }
  const median = (a: number[]) => [...a].sort((p, q) => p - q)[Math.floor(a.length / 2)] ?? 0
  let within = 0
  let total = 0
  for (const [group, g] of [...groups].sort()) {
    if (g.real.length < 10) continue
    const ratio = median(g.drawn.map((d, i) => d / g.real[i]!))
    total += g.real.length
    within += g.drawn.filter((d, i) => Math.abs(d / g.real[i]! - 1) <= 0.25).length
    check(
      `river widths: ${group} drawn at its real width`,
      ratio > 0.85 && ratio < 1.15,
      `real ${median(g.real).toFixed(1)} m, drawn ${median(g.drawn).toFixed(1)} m (before ${median(g.before).toFixed(1)} m), ${g.real.length} samples`,
    )
  }
  check('river widths: 80 % of samples within a quarter of the real width', within >= total * 0.8, `${within} of ${total}`)
}

// Water over the shaped channel: the bed under the inner part of each cross-section stays under
// the surface by a safe margin, deepest at the centre, and the banks rise out of it at the edge.
{
  let probes = 0
  let shallow = 0
  let worst = Infinity
  let worstAt = ''
  let edges = 0
  let dryEdges = 0
  for (const ribbon of data.ribbons) {
    if (ribbon.kind !== WATERWAY.river) continue
    const position = ribbon.geometry.getAttribute('position')
    for (let s = 0; s < ribbon.widths.length; s++) {
      if (ribbon.mouth[s]! > 0 || ribbon.joinRibbon[s] || !Number.isNaN(ribbon.cap[s]!) || !ribbon.next[s]) continue
      const cx = ribbon.centres[s * 2]!
      const cz = ribbon.centres[s * 2 + 1]!
      if (railway(cx, cz)) continue
      const y = position.getY(s * 2)
      const half = ribbon.widths[s]! / 2
      const ux = (ribbon.ground[s * 4]! - cx) / half
      const uz = (ribbon.ground[s * 4 + 1]! - cz) / half
      for (const u of [-0.6, -0.3, 0, 0.3, 0.6]) {
        const below = y - field.sampleHeight(cx + ux * half * u, cz + uz * half * u)
        probes++
        if (below < BED_CLEAR) shallow++
        if (below < worst) {
          worst = below
          worstAt = `${cx.toFixed(0)},${cz.toFixed(0)}`
        }
      }
      for (const side of [-1, 1]) {
        const out = half + 3
        edges++
        if (field.sampleHeight(cx + ux * out * side, cz + uz * out * side) > y) dryEdges++
      }
    }
  }
  check(`rivers: the bed stays ${BED_CLEAR} m under the water across the inner 60 % at 99 % of probes`, shallow <= probes * 0.01, `${shallow} of ${probes} shallower, worst ${worst.toFixed(2)} m (${worstAt})`)
  console.log(`info rivers: ground 3 m past the drawn edge is over the water at ${edges ? ((100 * dryEdges) / edges).toFixed(1) : 0} % of ${edges} probes`)
}

// A far chunk skips the channel the rivers are cut into, so the water is laid on that level's
// ground (`Water.drawnGround`).
for (const step of LOD_STEPS) {
  const drawn = { height: (x: number, z: number) => (step === 1 ? field.sampleHeight(x, z) : levelHeight(field, x, z, step)) }
  const tally = [0, 0].map(() => ({ n: 0, covered: 0, worst: -Infinity, at: '' }))
  for (const ribbon of data.ribbons) resnap(ribbon, field, -Infinity, -Infinity, Infinity, Infinity, drawn)
  for (const ribbon of data.ribbons) {
    const t = tally[ribbon.kind]!
    const position = ribbon.geometry.getAttribute('position')
    const g = ribbon.ground
    for (let s = 0; s + 1 < ribbon.widths.length; s++) {
      if (!ribbon.next[s]) continue
      if (ribbon.mouth[s]! > 0 || ribbon.mouth[s + 1]! > 0 || ribbon.joinRibbon[s] || ribbon.joinRibbon[s + 1]) continue
      if (!Number.isNaN(ribbon.ceiling[s]!) || !Number.isNaN(ribbon.ceiling[s + 1]!)) continue
      const y0 = position.getY(s * 2)
      const y1 = position.getY(s * 2 + 2)
      for (const a of [0.1, 0.5, 0.9]) {
        for (const b of [0.1, 0.5, 0.9]) {
          const lx = g[s * 4]! + (g[s * 4 + 4]! - g[s * 4]!) * a
          const lz = g[s * 4 + 1]! + (g[s * 4 + 5]! - g[s * 4 + 1]!) * a
          const rx = g[s * 4 + 2]! + (g[s * 4 + 6]! - g[s * 4 + 2]!) * a
          const rz = g[s * 4 + 3]! + (g[s * 4 + 7]! - g[s * 4 + 3]!) * a
          const x = lx + (rx - lx) * b
          const z = lz + (rz - lz) * b
          // The railway's embankment may run into a river's edge (`resnap`).
          if (railway(x, z)) continue
          const over = drawn.height(x, z) - (y0 + (y1 - y0) * a)
          t.n++
          if (over > 0.5) t.covered++
          if (over > t.worst) {
            t.worst = over
            t.at = `${x.toFixed(0)},${z.toFixed(0)}`
          }
        }
      }
    }
  }
  tally.forEach((t, kind) => {
    const share = (100 * t.covered) / Math.max(t.n, 1)
    check(
      `${kind === WATERWAY.river ? 'rivers' : 'streams'} at 1/${step} terrain detail: ground over the water at under 0.1 % of points`,
      share < 0.1,
      `${share.toFixed(3)} % of ${t.n} by over 0.5 m, worst ${t.worst.toFixed(2)} m (${t.at})`,
    )
  })
}
for (const ribbon of data.ribbons) resnap(ribbon, field)

{
  const starts: [number, number, string][] = []
  const ends: [number, number, string][] = []
  for (const ribbon of data.ribbons) {
    for (let s = 0; s < ribbon.widths.length; s++) {
      const x = ribbon.centres[s * 2]!
      const z = ribbon.centres[s * 2 + 1]!
      if (s === 0 || !ribbon.next[s - 1]) starts.push([x, z, ribbon.name])
      if (!ribbon.next[s]) ends.push([x, z, ribbon.name])
    }
  }
  // A stream crossing into the next terrain chunk ends one ribbon and starts
  // the next on the same section; those are one run.
  let seams = 0
  let seamAt = ''
  for (const [x, z, name] of ends) {
    for (const [sx, sz, other] of starts) {
      const d = Math.hypot(sx - x, sz - z)
      if (d > 0.01 && d < 2) {
        seams++
        seamAt ||= `${x.toFixed(0)},${z.toFixed(0)} ${name}/${other}`
      }
    }
  }
  check('waterways: no run of water ends where another starts', seams === 0, `${seams} seams${seamAt ? ` (${seamAt})` : ''}, ${ends.length} run ends`)

  let loose = 0
  let looseAt = ''
  let joins = 0
  for (const ribbon of data.ribbons) {
    const position = ribbon.geometry.getAttribute('position')
    for (let s = 0; s < ribbon.widths.length; s++) {
      if (ribbon.joinRibbon[s]) {
        joins++
        continue
      }
      if (ribbon.next[s] || ribbon.mouth[s]! > 0) continue
      const x = ribbon.centres[s * 2]!
      const z = ribbon.centres[s * 2 + 1]!
      const wet = waterAt(data.ribbons, x, z, 0)
      if (!wet || (wet.ribbon === ribbon && Math.abs(wet.section - s) < 4)) continue
      const tx = wet.ribbon.centres[wet.section * 2]!
      const tz = wet.ribbon.centres[wet.section * 2 + 1]!
      if (Math.hypot(tx - x, tz - z) < 0.01) continue
      if (position.getY(s * 2) > wet.ribbon.geometry.getAttribute('position').getY(wet.section * 2) + 0.02) {
        loose++
        looseAt ||= `${x.toFixed(0)},${z.toFixed(0)}`
      }
    }
  }
  check('waterways: every end on other water runs in under its surface', loose === 0, `${loose} loose ends${looseAt ? ` (${looseAt})` : ''}, ${joins} confluence sections`)

  let buried = 0
  let bridged = 0
  let buriedAt = ''
  for (const ribbon of data.ribbons) {
    const position = ribbon.geometry.getAttribute('position')
    for (let s = 0; s < ribbon.widths.length; s++) {
      const x = ribbon.centres[s * 2]!
      const z = ribbon.centres[s * 2 + 1]!
      if (Number.isNaN(ribbon.ceiling[s]!) || railway(x, z)) continue
      bridged++
      if (field.sampleHeight(x, z) > position.getY(s * 2) + 0.05) {
        buried++
        buriedAt ||= `${x.toFixed(0)},${z.toFixed(0)}`
      }
    }
  }
  check('rivers: the water under a road bridge shows over the ground at 95 % of sections', buried <= bridged * 0.05, `${buried} of ${bridged} under the ground${buriedAt ? ` (first ${buriedAt})` : ''}`)
}

{
  // River stones round Bernina Suot and down the Ova da Bernina: varied, and gathered where the water is white.
  for (const ribbon of data.ribbons) resnap(ribbon, field)
  const banks = new RiverBanks(createFrameUniforms(), data.ribbons, { height: (x, z) => field.sampleHeight(x, z) }, () => NaN, data.line)
  const at = toWorld(46.4320, 9.9955)
  for (let k = 0; k < 40; k++) {
    banks.update(at.x, at.z)
    while (banks.step());
  }
  const m = new Matrix4()
  const p = new Vector3()
  const q = new Quaternion()
  const sc = new Vector3()
  const sizes: number[] = []
  const shapes = new Set<number>()
  const proportions = new Set<string>()
  const positions = new Set<string>()
  let calmStones = 0
  let whiteStones = 0
  const meshes = banks.group.children.filter((c): c is InstancedMesh => (c as InstancedMesh).isInstancedMesh)
  meshes.forEach((mesh, shape) => {
    for (let k = 0; k < mesh.count; k++) {
      mesh.getMatrixAt(k, m)
      m.decompose(p, q, sc)
      if (Math.hypot(p.x - at.x, p.z - at.z) > 1500) continue
      shapes.add(shape)
      sizes.push(Math.max(sc.x, sc.z))
      proportions.add(`${shape}:${(sc.y / sc.x).toFixed(2)}:${(sc.z / sc.x).toFixed(2)}`)
      positions.add(`${p.x.toFixed(1)},${p.z.toFixed(1)}`)
      const wet = waterAt(data.ribbons, p.x, p.z, 4)
      if (!wet || wet.ribbon.kind !== WATERWAY.river) continue
      if (whiteWaterAt(wet.ribbon, wet.section) > 0.35) whiteStones++
      else if (whiteWaterAt(wet.ribbon, wet.section) < 0.1) calmStones++
    }
  })
  let calmLength = 0
  let whiteLength = 0
  // Slim streams break white only at drops (see the mist and water tests); the rivers carry the stones.
  for (const ribbon of data.ribbons) {
    if (ribbon.kind !== WATERWAY.river) continue
    for (let s = 0; s + 1 < ribbon.widths.length; s++) {
      if (!ribbon.next[s] || Math.hypot(ribbon.centres[s * 2]! - at.x, ribbon.centres[s * 2 + 1]! - at.z) > 1500) continue
      const length = Math.hypot(ribbon.centres[s * 2 + 2]! - ribbon.centres[s * 2]!, ribbon.centres[s * 2 + 3]! - ribbon.centres[s * 2 + 1]!)
      const white = whiteWaterAt(ribbon, s)
      if (white > 0.35) whiteLength += length
      else if (white < 0.1) calmLength += length
    }
  }
  sizes.sort((a, b) => a - b)
  const small = sizes[Math.floor(sizes.length * 0.1)] ?? 0
  const large = sizes[Math.floor(sizes.length * 0.97)] ?? 0
  const largest = sizes[sizes.length - 1] ?? 0
  check('river stones: every shape used', shapes.size === STONE_SHAPES, `${shapes.size} of ${STONE_SHAPES}, ${sizes.length} stones`)
  check('river stones: pebbles to boulders', small < 0.35 && large > 0.9 && largest > 1.5, `10 % under ${small.toFixed(2)} m, 3 % over ${large.toFixed(2)} m, largest ${largest.toFixed(2)} m across`)
  check('river stones: each with its own proportions', proportions.size > sizes.length * 0.9, `${proportions.size} of ${sizes.length}, ${positions.size} places`)
  const calmRate = calmStones / Math.max(calmLength, 1)
  const whiteRate = whiteStones / Math.max(whiteLength, 1)
  check('river stones: gathered in white water, few in calm reaches', whiteLength > 30 && whiteRate > calmRate * 4,
    `${(whiteRate * 100).toFixed(1)} per 100 m of white water over ${whiteLength.toFixed(0)} m, ${(calmRate * 100).toFixed(1)} per 100 m of calm water over ${calmLength.toFixed(0)} m`)

  // Slim stream banks: at the water's height at its edge, then easing down to the meadow, never a raised lip.
  let slimVertices = 0
  let raised = 0
  let highest = 0
  let edges = 0
  let stepped = 0
  for (const child of banks.group.children) {
    if (!(child instanceof Mesh) || child.name !== 'river-banks') continue
    const position = child.geometry.getAttribute('position')
    const bank = child.geometry.getAttribute('aBank')
    for (let v = 0; v < position.count; v++) {
      // A negative lip marks a slim stream; the first vertex of each side lies under the water.
      if (bank.getZ(v) >= 0 || bank.getX(v) < -0.1 || bank.getY(v) <= 0) continue
      const y = position.getY(v)
      const water = y - bank.getX(v)
      const ground = field.sampleHeight(position.getX(v), position.getZ(v))
      slimVertices++
      if (y - Math.max(water, ground) > 0.15) raised++
      highest = Math.max(highest, y - Math.max(water, ground))
      if (bank.getW(v) !== 0) continue
      edges++
      if (y - water > 0.05 && y - ground > 0.12) stepped++
    }
  }
  // A few stand a little over a ridge in the ground between two sections, which the straight strip has to clear.
  check('slim streams: no raised bank beside the water', slimVertices > 500 && raised <= slimVertices * 0.02 && highest < 0.4,
    `${raised} of ${slimVertices} bank points over 15 cm above both water and ground, highest ${highest.toFixed(2)} m`)
  check('slim streams: the bank meets the water at its own height', edges > 100 && stepped <= edges * 0.01, `${stepped} of ${edges} edges stand over the water`)
  banks.dispose()

  // Spray and mist over the rapids, none over calm water, lighter on phones.
  const layout = { puff: new Float32Array(MIST_MAX * 4), mist: new Float32Array(MIST_MAX * 4), flow: new Float32Array(MIST_MAX * 2), count: 0 }
  let rapids = 0
  let misty = 0
  let calmMist = 0
  let farMist = 0
  for (const ribbon of data.ribbons) {
    for (let s = 0; s + 1 < ribbon.widths.length; s++) {
      if (!ribbon.next[s] || Math.min(whiteWaterAt(ribbon, s), whiteWaterAt(ribbon, s + 1)) < 0.5) continue
      const x = ribbon.centres[s * 2]!
      const z = ribbon.centres[s * 2 + 1]!
      rapids++
      layoutMist(data.ribbons, x, z, 1, layout)
      let here = 0
      for (let k = 0; k < layout.count; k++) {
        const d = Math.hypot(layout.puff[k * 4]! - x, layout.puff[k * 4 + 2]! - z)
        if (d < 12) here++
        if (d > MIST_FADE[1] + 60) farMist++
        const wet = waterAt(data.ribbons, layout.puff[k * 4]!, layout.puff[k * 4 + 2]!, 1)
        if (wet && whiteWaterAt(wet.ribbon, wet.section) < 0.1) calmMist++
      }
      if (here > 0) misty++
      if (rapids >= 60) break
    }
    if (rapids >= 60) break
  }
  check('mist: spray and mist rise at the rapids', rapids > 10 && misty >= rapids * 0.9, `${misty} of ${rapids} rapids`)
  check('mist: none over calm water, none past its fade', calmMist === 0 && farMist === 0, `${calmMist} over calm water, ${farMist} too far`)
  const suot = toWorld(46.4320, 9.9955)
  const full = layoutMist(data.ribbons, suot.x, suot.z, 1, layout)
  const third = layoutMist(data.ribbons, suot.x, suot.z, 0.35, layout)
  check('mist: a share of a third draws about a third', full > 0 && third <= full * 0.45, `${third} of ${full} puffs and droplets`)
}

console.log(`\n${failures === 0 ? 'all passed' : `${failures} failed`} in ${((performance.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
