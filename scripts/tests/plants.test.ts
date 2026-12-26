// Run with `npm run test:foliage`. The code-made plants: variants, detail, proportions from the reference sheet, colours and the packed layout.
import { palette } from '../../app/engine/palette'
import {
  BROADLEAF_KINDS, broadleafKind, FLOWER_SPECIES, flowerSpecies, isBentPine, packColour, packFlags, packTrees, SHRUB_KINDS, shrubKind, TEXELS_PER_VERTEX,
  TREE_GROUPS, TREE_NEAR_GROUP, treeShapes, TRIANGLE_LIMITS, variantCount,
} from '../../app/engine/foliage/plants'
import { decodeSurface, PATTERN, SUBKIND_STEP, SURFACE, TRUNK_MIN_PIXELS, TRUNK_MIN_RADIUS, trunkGrowth, VERTEX_FLOATS, linear, type PlantShape } from '../../app/engine/foliage/plants/kit'
import { bakeGeometry } from '../../app/engine/systems/foliage/impostors'
import { SPECIES } from '../../app/engine/foliage/placement'
import { frameDirection, hemiOctDecode, hemiOctEncode, IMPOSTOR_FRAMES, impostorVariants, nearestFrame } from '../../app/engine/foliage/impostor-grid'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `  ${detail}` : ''}`)
}
const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length

const started = performance.now()
const all = TREE_GROUPS.map((group) => treeShapes(group))
const buildMs = performance.now() - started
check('plants: every group builds in under 1.5 s', buildMs < 1500, `${buildMs.toFixed(0)} ms`)

check('plants: 16 variants per conifer, 15 broadleaves, 20 shrubs (four of each kind), 8 tufts, two of each flower',
  TREE_GROUPS.every((group, g) => all[g]!.length === variantCount(group)) && variantCount('spruce') === 16 && variantCount('broadleaf') === 15 &&
    variantCount('shrub') === 20 && variantCount('tuft') === 8 && variantCount('flowers') === FLOWER_SPECIES.length * 2,
  TREE_GROUPS.map((group, g) => `${group} ${all[g]!.length}`).join(', '))

for (const group of TREE_GROUPS) {
  const shapes = treeShapes(group)
  const most = Math.max(...shapes.map((s) => s.triangles))
  check(`${group}: triangles within ${TRIANGLE_LIMITS[group]}`, most <= TRIANGLE_LIMITS[group], `${Math.min(...shapes.map((s) => s.triangles))} to ${most}, mean ${mean(shapes.map((s) => s.triangles)).toFixed(0)}`)
  let bad = 0
  for (const shape of shapes) {
    for (let v = 0; v < shape.triangles * 3; v++) {
      const o = v * VERTEX_FLOATS
      const [surface, snow, pick, pattern] = [0, 1, 2, 3].map((k) => shape.flags[v * 4 + k]!)
      const light = shape.data[o + 11]!
      const sway = shape.data[o + 10]!
      if (surface! > 3 || snow! > 1 || pick! > 63 || pattern! > PATTERN.mass || !(light >= 0 && light <= 1) || !(sway >= 0 && sway <= 1)) bad++
      // A clump card's u and v are its corner's offset in metres; a ribbon's v runs -1 to 1 across it.
      const across = pattern === PATTERN.card ? 12 : 1.001
      if (surface !== SURFACE.bark && !(Math.abs(shape.data[o + 9]!) <= across)) bad++
      if (!Number.isFinite(shape.data[o]!) || !Number.isFinite(shape.data[o + 4]!)) bad++
    }
  }
  check(`${group}: every vertex has a surface, pattern, sway and light in range`, bad === 0, `${bad} bad`)
}

/** Width over height, from the foliage and bark. */
const aspect = (s: PlantShape) => (2 * s.reach) / s.height

// The detailed version replaces the lighter one at the band's edge, so both must stand the same size.
const sizeGap = SPECIES.flatMap((species, k) => treeShapes(species).map((mid, v) => {
  const near = treeShapes(TREE_GROUPS[TREE_NEAR_GROUP + k]!)[v]!
  return Math.max(Math.abs(near.height - mid.height) / mid.height, Math.abs(near.reach - mid.reach) / mid.reach)
}))
check('trees: the detailed and the lighter version stand the same size', Math.max(...sizeGap) < 0.25, `worst ${(Math.max(...sizeGap) * 100).toFixed(0)} %`)
const cards = (s: PlantShape) => Array.from({ length: s.triangles * 3 }, (_, v) => s.flags[v * 4 + 3]).filter((p) => p === PATTERN.card).length / 6
const masses = (s: PlantShape) => s.masses
const CROWN_GROUPS = TREE_GROUPS.slice(0, 4).concat(TREE_GROUPS.slice(TREE_NEAR_GROUP, TREE_NEAR_GROUP + 4))
check('trees: every crown is foliage masses, no painted cards', CROWN_GROUPS.every((g) => treeShapes(g).every((s) => masses(s) > 0 && cards(s) === 0)))
/**
 * Masses per crown, per detail: near, a frond, tuft or pad on each branch;
 * mid, a shelf on every third spruce whorl, a tuft or pad a branch on
 * every other tier, a body and nine leaf masses on a broadleaf.
 */
const MASS_COUNTS: Partial<Record<(typeof TREE_GROUPS)[number], [number, number]>> = {
  spruce: [6, 14], sprucenear: [60, 130], larch: [8, 30], larchnear: [50, 120], stonepine: [12, 36], stonepinenear: [50, 120], broadleaf: [10, 10], broadleafnear: [23, 23],
}
for (const [group, [low, high]] of Object.entries(MASS_COUNTS) as [(typeof TREE_GROUPS)[number], [number, number]][]) {
  const counts = treeShapes(group).map(masses)
  check(`${group}: ${low} to ${high} foliage masses a crown`, counts.every((n) => n >= low && n <= high), `${Math.min(...counts)} to ${Math.max(...counts)}`)
}
check('trees: the detailed version has more masses and more triangles', SPECIES.every((species, k) => treeShapes(species).every((mid, v) => {
  const near = treeShapes(TREE_GROUPS[TREE_NEAR_GROUP + k]!)[v]!
  return near.triangles > mid.triangles && masses(near) > masses(mid)
})))
{
  // The shader cuts a mass's outline from its own normal and pick alone, so the normal must be a unit vector and the pick shared.
  let bad = 0
  let total = 0
  for (const group of CROWN_GROUPS.concat(['shrub', 'shrubnear'])) {
    for (const s of treeShapes(group)) {
      for (let v = 0; v < s.triangles * 3; v++) {
        if (s.flags[v * 4 + 3] !== PATTERN.mass) continue
        const o = v * VERTEX_FLOATS
        total++
        if (Math.abs(Math.hypot(s.data[o + 12]!, s.data[o + 13]!, s.data[o + 14]!) - 1) > 1e-3 || s.data[o + 15]! <= 0) bad++
        // The three corners of a triangle belong to one mass, so they share its pick.
        if (v % 3 > 0 && s.flags[v * 4 + 2] !== s.flags[(v - 1) * 4 + 2]) bad++
      }
    }
  }
  check('masses: every vertex carries a unit own normal, a radius and its mass\'s pick', total > 0 && bad === 0, `${bad} of ${total} vertices`)
}
{
  // Closed bark tubes and foliage masses must face outward; open leaf/needle spray ribbons are double-sided.
  let inward = 0
  let total = 0
  for (const group of CROWN_GROUPS) {
    for (const s of treeShapes(group)) {
      for (let t = 0; t < s.triangles; t++) {
        const surf = s.flags[t * 12]!
        const pat = s.flags[t * 12 + 3]!
        if (surf !== SURFACE.bark && pat !== PATTERN.mass) continue
        const at = (k: number, i: number) => s.data[(t * 3 + k) * VERTEX_FLOATS + i]!
        const e1 = [0, 1, 2].map((i) => at(1, i) - at(0, i))
        const e2 = [0, 1, 2].map((i) => at(2, i) - at(0, i))
        const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!]
        if (Math.hypot(n[0]!, n[1]!, n[2]!) < 1e-9) continue
        const slot = pat === PATTERN.mass ? 12 : 4
        const out = [0, 1, 2].map((i) => at(0, slot + i) + at(1, slot + i) + at(2, slot + i))
        total++
        if (n[0]! * out[0]! + n[1]! * out[1]! + n[2]! * out[2]! < 0) inward++
      }
    }
  }
  check('trees: every closed bark and mass triangle faces out', total > 0 && inward === 0, `${inward} of ${total} inward`)
}

{
  // Trunks must be solid: bark's surface is decoded in the shader from an interpolated float, and must never read as a leaf, which is cut to a pattern.
  let wrong = 0
  for (let surface = 0; surface <= 3; surface++) {
    for (let subKind = 0; subKind < 5; subKind++) {
      for (const error of [-2e-3, -1e-6, 0, 1e-6, 2e-3]) {
        const d = decodeSurface(surface + subKind * SUBKIND_STEP + error)
        if (d.subKind !== subKind || Math.abs(d.surface - surface) > 0.01 || (surface === SURFACE.bark) !== d.surface < 0.5) wrong++
      }
    }
  }
  check('trunks: bark decodes as bark, never as a cut leaf surface, under interpolation error', wrong === 0, `${wrong} wrong`)

  // Every bark vertex carries its tube's radius, so the shader can keep a trunk a couple of pixels wide.
  let bad = 0
  let thinTrunks = 0
  for (const group of CROWN_GROUPS) {
    for (const s of treeShapes(group)) {
      let thickest = 0
      for (let v = 0; v < s.triangles * 3; v++) {
        if (s.flags[v * 4] !== SURFACE.bark) continue
        const r = s.data[v * VERTEX_FLOATS + 15]!
        if (!(r >= 0 && r < 2)) bad++
        thickest = Math.max(thickest, r)
      }
      if (thickest < TRUNK_MIN_RADIUS) thinTrunks++
    }
  }
  check('trunks: every bark vertex carries its tube radius, and every trunk keeps its width on screen', bad === 0 && thinTrunks === 0, `${bad} bad, ${thinTrunks} thin trunks`)

  // 1080 rows over 60 degrees: a pixel spans 1 / 935 radians.
  const pixel = 1 / 935
  const width = (d: number, r: number) => (2 * (r + trunkGrowth(d, pixel, r))) / (d * pixel)
  check('trunks: a 0.25 m trunk is at least two pixels wide out to 560 m', [150, 300, 560].every((d) => width(d, 0.25) >= TRUNK_MIN_PIXELS - 1e-9),
    [150, 300, 560].map((d) => `${d} m ${width(d, 0.25).toFixed(1)} px`).join(', '))
  check('trunks: near trunks and twigs keep their true width, and no trunk grows past three times its own', trunkGrowth(20, pixel, 0.25) === 0 && trunkGrowth(300, pixel, 0.03) === 0 && trunkGrowth(4000, pixel, 0.25) <= 0.5)
}
// Shrubs swap at 42 to 58 m, where a fifth of a metre is under a pixel, so a low mat is measured against 1 m.
const shrubGap = treeShapes('shrub').map((mid, v) => {
  const near = treeShapes('shrubnear')[v]!
  return Math.max(Math.abs(near.height - mid.height) / Math.max(mid.height, 1), Math.abs(near.reach - mid.reach) / Math.max(mid.reach, 1))
})
check('shrubs: the detailed and the lighter version stand the same size', Math.max(...shrubGap) < 0.3, `worst ${(Math.max(...shrubGap) * 100).toFixed(0)} %`)

// Proportions from assets/reference/vegetation/SPECIES.md, at scale 1 (placement scales 0.7 to 1.3).
const spruce = treeShapes('sprucenear')
const larch = treeShapes('larchnear')
const pine = treeShapes('stonepinenear')
const range = (shapes: PlantShape[], f: (s: PlantShape) => number) => `${Math.min(...shapes.map(f)).toFixed(1)} to ${Math.max(...shapes.map(f)).toFixed(1)}`
check('spruce: 17 to 24 m, a narrow cone (spray tips included)', spruce.every((s) => s.height >= 17 && s.height <= 24.5 && aspect(s) < 0.62), `height ${range(spruce, (s) => s.height)} m, width over height ${range(spruce, aspect)}`)
check('larch: 17 to 25 m, crown base higher than a spruce\'s', larch.every((s) => s.height >= 17 && s.height <= 25.5) && mean(larch.map((s) => s.crownBase / s.height)) > mean(spruce.map((s) => s.crownBase / s.height)),
  `height ${range(larch, (s) => s.height)} m, crown base ${(mean(larch.map((s) => s.crownBase / s.height)) * 100).toFixed(0)} % against spruce ${(mean(spruce.map((s) => s.crownBase / s.height)) * 100).toFixed(0)} %`)
check('stone pine: 10 to 19 m, rounder than spruce', pine.every((s) => s.height >= 10 && s.height <= 19.5) && mean(pine.map(aspect)) > mean(spruce.map(aspect)) * 1.4,
  `height ${range(pine, (s) => s.height)} m, width over height ${mean(pine.map(aspect)).toFixed(2)} against spruce ${mean(spruce.map(aspect)).toFixed(2)}`)
const broad = treeShapes('broadleafnear')
const broadAspect = (kind: string) => mean(broad.filter((s) => broadleafKind(s.variant) === kind).map(aspect))
check('broadleaves: chestnut and walnut wide, birch slim', broadAspect('chestnut') > broadAspect('birch') * 1.5 && broadAspect('walnut') > broadAspect('birch') * 1.5,
  BROADLEAF_KINDS.map((k) => `${k} ${broadAspect(k).toFixed(2)}`).join(', '))
const shrubs = treeShapes('shrubnear')
const shrubHeight = (kind: string) => shrubs.filter((s) => shrubKind(s.variant) === kind).map((s) => s.height)
const heights: Record<string, [number, number]> = { alder: [1.5, 3.2], mountainpine: [1.1, 2.8], juniper: [0.2, 0.8], alpinerose: [0.4, 1.2], willow: [0.5, 1.5] }
check('shrubs: each kind at its real height', SHRUB_KINDS.every((kind) => shrubHeight(kind).every((h) => h >= heights[kind]![0] && h <= heights[kind]![1])),
  SHRUB_KINDS.map((kind) => `${kind} ${Math.min(...shrubHeight(kind)).toFixed(1)} to ${Math.max(...shrubHeight(kind)).toFixed(1)} m`).join(', '))
const bent = treeShapes('stonepine').filter((s) => isBentPine(s.variant))
const leanOf = (s: PlantShape) => {
  let x = 0
  let n = 0
  for (let i = 0; i < s.data.length; i += VERTEX_FLOATS) {
    if (s.data[i + 1]! < s.height * 0.6) continue
    x += s.data[i]!
    n++
  }
  return x / n
}
check('stone pine: the wind-bent treeline pines lean to +x', bent.length === 4 && bent.every((s) => leanOf(s) > 0.5), bent.map((s) => leanOf(s).toFixed(1)).join(', '))

/** Hue in degrees, saturation 0 to 1, of an sRGB hex. */
function hueOf(hex: number): { h: number; s: number } {
  const r = ((hex >> 16) & 255) / 255
  const g = ((hex >> 8) & 255) / 255
  const b = (hex & 255) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d > 0) h = max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4)
  return { h: (h + 360) % 360, s: max > 0 ? d / max : 0 }
}
const greens: [string, number][] = [['larch needles', palette.larchNeedle], ['larch shoots', palette.larchShoot], ['spruce needles', palette.spruceNeedle],
  ['stone pine needles', palette.stonePineNeedle], ['grass blades', palette.grassBlade], ['grass tips', palette.grassBladeTip], ['crown depth', palette.crownDeep]]
check('colours: summer foliage and grass are green, not yellow or lime (hue 90 to 150 degrees)', greens.every(([, hex]) => hueOf(hex).h >= 90 && hueOf(hex).h <= 150),
  greens.map(([name, hex]) => `${name} ${hueOf(hex).h.toFixed(0)}`).join(', '))
check('colours: saturated, lively greens (saturation 0.35 or more)', greens.every(([, hex]) => hueOf(hex).s >= 0.35), greens.map(([name, hex]) => `${name} ${hueOf(hex).s.toFixed(2)}`).join(', '))
const deep = linear(palette.crownDeep)
check('colours: the crown\'s depth is a cool green, not black', deep[1] > deep[0] * 1.5 && deep[2] > deep[0] && deep[1] > 0.02, deep.map((c) => c.toFixed(3)).join(', '))

// Every tuft is painted tufts from the kit; every flower species grows and shows its petals.
const tufts = treeShapes('tuft')
check('grass: every tuft is two painted tuft cards', tufts.every((s) => cards(s) === 2), tufts.map(cards).join(', '))
check('grass: tufts 0.3 to 0.9 m tall', tufts.every((s) => s.height >= 0.3 && s.height <= 0.9), range(tufts, (s) => s.height))
const flowers = treeShapes('flowers')
check('flowers: every species in the mix has petals', FLOWER_SPECIES.every((species) => flowers.some((s) => flowerSpecies(s.variant) === species &&
  Array.from({ length: s.triangles * 3 }, (_, v) => s.flags[v * 4]).includes(SURFACE.petals))))

// The packed texture reads back what was built.
{
  const shapes = [treeShapes('sprucenear').slice(0, 2), treeShapes('flowers').slice(0, 3)]
  const packed = packTrees(shapes)
  let wrong = 0
  shapes.forEach((group, g) => group.forEach((shape, v) => {
    for (let i = 0; i < shape.triangles * 3; i += 7) {
      const o = (packed.groups[g]!.first + (v * packed.groups[g]!.vertices + i) * TEXELS_PER_VERTEX) * 4
      const packedColour = packColour(shape.colours[i * 3]!, shape.colours[i * 3 + 1]!, shape.colours[i * 3 + 2]!)
      const flags = packFlags(shape.flags[i * 4]!, shape.flags[i * 4 + 1]!, shape.flags[i * 4 + 2]!, shape.flags[i * 4 + 3]!)
      if (packed.data[o] !== shape.data[i * VERTEX_FLOATS] || packed.data[o + 3] !== packedColour || packed.data[o + 7] !== flags || packed.data[o + 11] !== shape.data[i * VERTEX_FLOATS + 11]) wrong++
      if (packed.data[o + 12] !== shape.data[i * VERTEX_FLOATS + 12] || packed.data[o + 15] !== shape.data[i * VERTEX_FLOATS + 15]) wrong++
    }
  }))
  check('pack: position, colour, flags, light and mass read back from the texture', wrong === 0, `${wrong} wrong`)
  const back = (packColour(0.02, 0.1, 0.03) % 256) / 255
  check('pack: colour kept as its square root, so dark greens keep their steps', Math.abs(back * back - 0.02) < 0.002)
}

// Impostor views: each frame's direction maps back to itself, and a direction finds the frame nearest it.
{
  let wrong = 0
  let worst = 0
  for (let i = 0; i < IMPOSTOR_FRAMES; i++) for (let j = 0; j < IMPOSTOR_FRAMES; j++) {
    const d = frameDirection(i, j)
    const [u, v] = hemiOctEncode(...d)
    const back = hemiOctDecode(u, v)
    worst = Math.max(worst, Math.hypot(back[0] - d[0], back[1] - d[1], back[2] - d[2]))
    const [ni, nj] = nearestFrame(...d)
    if (ni !== i || nj !== j || d[1] < -1e-6) wrong++
  }
  check('impostors: every view over the upper hemisphere, each found again from its own direction', wrong === 0 && worst < 1e-6, `${wrong} wrong, error ${worst.toExponential(1)}`)
  // Between neighbouring views the direction turns by at most this much, so the nearest view is never far off.
  let widest = 0
  for (let i = 0; i + 1 < IMPOSTOR_FRAMES; i++) for (let j = 0; j < IMPOSTOR_FRAMES; j++) {
    const a = frameDirection(i, j)
    const c = frameDirection(i + 1, j)
    widest = Math.max(widest, Math.acos(Math.min(1, a[0] * c[0] + a[1] * c[1] + a[2] * c[2])))
  }
  check('impostors: neighbouring views under 30 degrees apart', widest < (30 * Math.PI) / 180, `${((widest * 180) / Math.PI).toFixed(1)} degrees`)
  check('impostors: every broadleaf kind and every bent pine has its own atlas cell', impostorVariants('broadleaf') === 5 && impostorVariants('stonepine') % 4 === 0)
}

{
  // The far trees are baked from the near trees: the bake must read each crown's colour, light and masses unchanged.
  let off = 0
  let total = 0
  for (const group of TREE_GROUPS.slice(TREE_NEAR_GROUP, TREE_NEAR_GROUP + 4)) {
    for (const shape of treeShapes(group).slice(0, 4)) {
      const g = bakeGeometry(shape)
      const colour = g.getAttribute('color').array
      const light = g.getAttribute('aLight').array
      const kind = g.getAttribute('aShape').array
      for (let v = 0; v < shape.triangles * 3; v++) {
        total++
        const same = [0, 1, 2].every((i) => Math.abs(colour[v * 3 + i]! - shape.colours[v * 3 + i]!) < 1e-6) &&
          Math.abs(light[v]! - shape.data[v * VERTEX_FLOATS + 11]!) < 1e-6 && kind[v * 4 + 2] === shape.flags[v * 4 + 3]
        if (!same) off++
      }
      g.dispose()
    }
  }
  check('impostors: the bake reads every near crown vertex\'s colour, light and pattern unchanged', total > 0 && off === 0, `${off} of ${total} off`)
}

console.log(failures === 0 ? '\nall plant checks passed' : `\n${failures} plant check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
