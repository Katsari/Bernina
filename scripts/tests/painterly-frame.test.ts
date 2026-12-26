/**
 * The gouache frame's look data and colour maths hold the colour rules: the
 * grade never pushes anything but the train's red past the chroma ceiling,
 * the value bands never jump, darks turn cool and lights warm, and every
 * tuning value sits inside the range its comment gives the panel, and the
 * Kuwahara weighs its sectors the same on a night frame as at noon. Also the
 * shots tool's review sheet: every review place in every mood.
 *
 *   npx tsx scripts/tests/painterly-frame.test.ts
 */
import { readFileSync } from 'node:fs'
import { FRAME_LOOK } from '../../app/engine/painterly/look/frame'
import { CHROMA_CEILING, SHADOW_HUE, TRAIN_RED } from '../../app/engine/painterly/look/palette'
import { NEUTRAL_KEY_GRADE, chromaCurve, gouacheGrade, linearToOklab, oklabToLinear, tintAt, trainShare, valueBands } from '../../app/engine/render/gouache-colour'
import { inflateRawSync } from 'node:zlib'
import { LUT_MOODS, LUT_SIZE, applyLut, identityLut, lutPath, packLut, unpackLut } from '../../app/engine/render/lut'
import { newPaintTints, paintTints } from '../../app/engine/lighting/paint-tint'
import { lookEntries, writeLook } from '../../server/utils/look-source'
import { DARKEST_LUMA, sectorCalm, varianceGain } from '../../app/engine/render/paint-weights'
import { COLOR_KEYS } from '../../app/engine/lighting/color-script'
import { REVIEW_MOODS, REVIEW_POSES, SHEETS, sheetProblems } from '../lib/sheet-spec'

let failed = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `  ${detail}` : ''}`)
}

const chroma = (r: number, g: number, b: number): number => {
  const lab = linearToOklab(r, g, b)
  return Math.hypot(lab.a, lab.b)
}
const hueOf = (a: number, b: number): number => (((Math.atan2(b, a) * 180) / Math.PI) + 360) % 360

{
  let worst = 0
  for (const [r, g, b] of [[0.2, 0.5, 0.8], [0.9, 0.6, 0.1], [0.05, 0.3, 0.02], [1, 1, 1], [0, 0, 0], [0.5, 0.5, 0.5]]) {
    const back = oklabToLinear(linearToOklab(r!, g!, b!))
    worst = Math.max(worst, Math.abs(back[0] - r!), Math.abs(back[1] - g!), Math.abs(back[2] - b!))
  }
  check('OKLab goes there and back', worst < 1e-5, `worst ${worst.toExponential(1)}`)
}

{
  const curve = (C: number): number => chromaCurve(C, FRAME_LOOK.grade.saturation, FRAME_LOOK.grade.chromaKnee)
  let highest = 0
  let falls = false
  for (let C = 0; C <= 0.4; C += 0.001) {
    highest = Math.max(highest, curve(C))
    if (curve(C + 0.001) < curve(C)) falls = true
  }
  check('the chroma curve never reaches the ceiling', highest < CHROMA_CEILING, `highest ${highest.toFixed(4)}, ceiling ${CHROMA_CEILING}`)
  check('the chroma curve never turns down', !falls)
  check('greys stay grey', curve(0) === 0)
}

{
  // Every colour on a grid of the display cube, graded: none but the train's band passes the ceiling.
  const look = FRAME_LOOK.grade
  let worst = 0
  let worstAt = ''
  const steps = 24
  for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps; j++) for (let k = 0; k <= steps; k++) {
    const [r, g, b] = [i / steps, j / steps, k / steps]
    const lab = linearToOklab(r, g, b)
    if (trainShare(lab.L, Math.hypot(lab.a, lab.b), hueOf(lab.a, lab.b)) > 0) continue
    const out = gouacheGrade(r, g, b, look)
    const C = chroma(...out)
    if (C > worst) {
      worst = C
      worstAt = `${r.toFixed(2)},${g.toFixed(2)},${b.toFixed(2)}`
    }
  }
  check('nothing outside the train band leaves the grade past the ceiling', worst <= CHROMA_CEILING + 1e-3, `highest ${worst.toFixed(4)} at ${worstAt}`)
}

{
  // The train's own red, measured on target 3: L 0.46, C 0.133, h 24.
  const h = (24 * Math.PI) / 180
  const red = oklabToLinear({ L: 0.46, a: 0.133 * Math.cos(h), b: 0.133 * Math.sin(h) })
  const out = gouacheGrade(red[0], red[1], red[2], FRAME_LOOK.grade)
  const C = chroma(...out)
  check('the train red keeps its chroma band', C >= TRAIN_RED.C[0] && C <= TRAIN_RED.C[1], `C ${C.toFixed(4)}`)
  check('the train red stays more saturated than the ceiling', C > CHROMA_CEILING)
  const orange = oklabToLinear({ L: 0.62, a: 0.13 * Math.cos((55 * Math.PI) / 180), b: 0.13 * Math.sin((55 * Math.PI) / 180) })
  check('a saturated orange roof is held under the ceiling', chroma(...gouacheGrade(orange[0], orange[1], orange[2], FRAME_LOOK.grade)) < CHROMA_CEILING)
}

{
  const { bands, bandSoftness, bandMix } = FRAME_LOOK.grade
  let jump = 0
  let falls = false
  for (let L = 0; L < 1; L += 0.0005) {
    const a = valueBands(L, bands, bandSoftness, bandMix)
    const b = valueBands(L + 0.0005, bands, bandSoftness, bandMix)
    jump = Math.max(jump, b - a)
    if (b < a - 1e-9) falls = true
  }
  check('value bands are soft: no step larger than a twentieth of a band', jump < 1 / bands / 20, `largest step ${jump.toFixed(4)}`)
  check('value bands keep the order of values', !falls)
  check('value bands are mixed back partly, never a hard posterise', bandMix > 0 && bandMix < 0.6)
  check('4 or 5 bands', bands >= 4 && bands <= 5)
}

{
  const [da, db] = tintAt(0.2, FRAME_LOOK.grade)
  const [la, lb] = tintAt(0.95, FRAME_LOOK.grade)
  const darkHue = hueOf(da, db)
  const lightHue = hueOf(la, lb)
  check('darks turn toward the shadow hue of the colour rules', darkHue >= SHADOW_HUE[0] && darkHue <= SHADOW_HUE[1], `${darkHue.toFixed(0)}°`)
  check('lights turn warm', lightHue >= 30 && lightHue <= 110, `${lightHue.toFixed(0)}°`)
  const [ma, mb] = tintAt(0.58, FRAME_LOOK.grade)
  check('mid values are left nearly as they are', Math.hypot(ma, mb) < 0.004, `${Math.hypot(ma, mb).toFixed(4)}`)
}

{
  const n = LUT_SIZE
  const lut = identityLut(n)
  let worst = 0
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = (x + y * n + z * n * n) * 4
    worst = Math.max(worst, Math.abs(lut[i]! / 255 - x / (n - 1)), Math.abs(lut[i + 1]! / 255 - y / (n - 1)), Math.abs(lut[i + 2]! / 255 - z / (n - 1)))
  }
  check('the identity lookup table maps every colour to itself', worst <= 0.5 / 255 + 1e-9, `${worst}`)
  check('a table packs and unpacks to itself', unpackLut(packLut(lut, n), n).every((v, i) => v === lut[i]))
  const [r, g, b] = applyLut(lut, n, 0.3, 0.55, 0.81)
  check('a colour between table points passes the identity table unchanged', Math.max(Math.abs(r - 0.3), Math.abs(g - 0.55), Math.abs(b - 0.81)) < 1 / 255)
}

{
  // The painted moods' tables come after the grade: they keep the ceiling and the train's red too.
  const encode = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)
  const decode = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  const through = (lut: Uint8Array, rgb: [number, number, number]): [number, number, number] =>
    applyLut(lut, LUT_SIZE, encode(rgb[0]), encode(rgb[1]), encode(rgb[2])).map(decode) as [number, number, number]
  const h = (24 * Math.PI) / 180
  const red = oklabToLinear({ L: 0.46, a: 0.133 * Math.cos(h), b: 0.133 * Math.sin(h) })
  for (const mood of LUT_MOODS) {
    const path = new URL(`../../public${lutPath(mood)}`, import.meta.url)
    const lut = unpackLut(new Uint8Array(inflateRawSync(readFileSync(path))), LUT_SIZE)
    let worst = 0
    let worstAt = ''
    let jump = 0
    const steps = 24
    for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps; j++) for (let k = 0; k <= steps; k++) {
      const [r, g, b] = [i / steps, j / steps, k / steps]
      const lab = linearToOklab(r, g, b)
      if (trainShare(lab.L, Math.hypot(lab.a, lab.b), hueOf(lab.a, lab.b)) > 0) continue
      const out = through(lut, gouacheGrade(r, g, b, FRAME_LOOK.grade))
      const C = chroma(...out)
      if (C > worst) {
        worst = C
        worstAt = `${r.toFixed(2)},${g.toFixed(2)},${b.toFixed(2)}`
      }
    }
    // Along every axis of a fine grid of graded colours, the table may stretch a step, never break it.
    const fine = 48
    for (let i = 0; i < fine; i++) for (let j = 0; j <= fine; j += 4) for (let k = 0; k <= fine; k += 4) {
      for (const axis of [0, 1, 2]) {
        const at = (t: number): [number, number, number] => {
          const v: [number, number, number] = [j / fine, k / fine, k / fine]
          v[axis] = t / fine
          if (axis !== 0) v[0] = j / fine
          if (axis === 2) v[1] = k / fine
          return gouacheGrade(v[0], v[1], v[2], FRAME_LOOK.grade)
        }
        const a = at(i)
        const b = at(i + 1)
        const step = (x: [number, number, number], y: [number, number, number]): number => {
          const p = linearToOklab(...x)
          const q = linearToOklab(...y)
          return Math.hypot(p.L - q.L, p.a - q.a, p.b - q.b)
        }
        jump = Math.max(jump, step(through(lut, a), through(lut, b)) - 2 * step(a, b))
      }
    }
    check(`the ${mood} table keeps everything but the train under the ceiling`, worst <= CHROMA_CEILING + 1e-3, `highest ${worst.toFixed(4)} at ${worstAt}`)
    const C = chroma(...through(lut, gouacheGrade(red[0], red[1], red[2], FRAME_LOOK.grade)))
    check(`the ${mood} table keeps the train red in its band`, C >= TRAIN_RED.C[0] && C <= TRAIN_RED.C[1], `C ${C.toFixed(4)}`)
    check(`the ${mood} table has no colour jumps`, jump <= 0.02, `worst step past twice the graded step ${jump.toFixed(4)} OKLab`)
  }
}

{
  const tints = newPaintTints()
  const shade: [number, number, number] = [0.9, 0.95, 1.1]
  const sums: number[] = []
  for (const [elevation, night, grey] of [[0.9, 0, 0], [0.12, 0, 0], [0.12, 0, 0.7], [-0.3, 1, 0], [0.02, 0.4, 0.3]] as const) {
    const m = paintTints(elevation, shade, night, grey, tints).mood
    sums.push(m[0] + m[1] + m[2] + m[3])
  }
  check('the mood weights always add up to 1', sums.every((s) => Math.abs(s - 1) < 1e-9), sums.map((s) => s.toFixed(3)).join(' '))
  check('a high clear sun takes the noon table', paintTints(0.9, shade, 0, 0, tints).mood[0] > 0.99)
  check('a low sun takes the golden table', paintTints(0.08, shade, 0, 0, tints).mood[1] > 0.6)
  check('grey weather takes the grey table', paintTints(0.9, shade, 0, 0.65, tints).mood[2] > 0.99)
  check('night takes no table', paintTints(-0.4, shade, 1, 0, tints).mood[3] > 0.99)
}

{
  const source = readFileSync(new URL('../../app/engine/painterly/look/frame.ts', import.meta.url), 'utf8')
  const entries = lookEntries(source)
  const numbers = entries.filter((e) => typeof e.value === 'number')
  const outside = numbers.filter((e) => !e.range || (e.value as number) < e.range[0] || (e.value as number) > e.range[1])
  check('every frame look number has a range in its comment, and sits inside it', numbers.length > 20 && outside.length === 0, outside.map((e) => e.path).join(', ') || `${numbers.length} values`)
  const read = (path: string): unknown => path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], FRAME_LOOK)
  check('the source reader finds the values the module exports', entries.length > 0 && entries.every((e) => read(e.path) === e.value))
  const written = writeLook(source, { 'kuwahara.radius': 4.5, 'glow.tint': '#102030' })
  const again = lookEntries(written)
  check('a save changes only the values asked for', written.split('\n').length === source.split('\n').length
    && again.find((e) => e.path === 'kuwahara.radius')?.value === 4.5 && again.find((e) => e.path === 'glow.tint')?.value === '#102030'
    && again.filter((e) => e.path !== 'kuwahara.radius' && e.path !== 'glow.tint').every((e, i) => e.value === entries.filter((x) => x.path !== 'kuwahara.radius' && x.path !== 'glow.tint')[i]!.value))
  let refused = 0
  const bads: Record<string, number | string>[] = [{ 'kuwahara.nothing': 1 }, { 'kuwahara.radius': 'x' }, { 'glow.tint': 'red' }, { 'kuwahara.radius': Number.NaN }]
  for (const bad of bads) {
    try {
      writeLook(source, bad)
    } catch {
      refused++
    }
  }
  check('a save refuses unknown paths, wrong types and bad colours', refused === 4)
}

{
  const review = SHEETS.review!
  const names = new Set(review.frames.map((f) => `${f.preset}-${f.time}-${f.weather}`))
  check('the review sheet is the six places at noon, golden, night, rain and snow', review.frames.length === 30 && names.size === 30 && REVIEW_POSES.length === 6 && REVIEW_MOODS.length === 5,
    `${review.frames.length} frames`)
  check('the review sheet holds only places, times and weathers the engine knows', sheetProblems(review).length === 0, sheetProblems(review).join('; '))
  check('a sheet with an unknown time or place is refused', sheetProblems({ frames: [{ preset: 'nowhere', time: 'teatime', weather: 'clear' }], columns: 1 }).length === 2)
}

{
  // An edge in a forest at noon: one calm sector and one across the edge, then the same patch ten times darker, as at night.
  const k = FRAME_LOOK.kuwahara
  const share = (luma: number, variances: number[], lifted: boolean): number[] => {
    const gain = lifted ? varianceGain(luma, k.varianceLuma) : 1
    const calm = variances.map((v) => sectorCalm(v, gain, k.hardness, k.sharpness))
    const total = calm.reduce((a, b) => a + b, 0)
    return calm.map((c) => c / total)
  }
  const noon = { luma: 0.2, variances: [0.0002, 0.004] }
  const shares = (darkening: number, lifted: boolean) => share(noon.luma * darkening, noon.variances.map((v) => v * darkening * darkening), lifted)
  const day = shares(1, true)
  const night = shares(0.1, true)
  const unlifted = shares(0.1, false)
  check('a night frame weighs the Kuwahara sectors as noon does', night.every((s, i) => Math.abs(s - day[i]!) < 1e-9), `noon ${day[0]!.toFixed(3)}, night ${night[0]!.toFixed(3)}`)
  check('without the lift the night sectors weigh almost evenly, the blur this prevents', unlifted[0]! < 0.6, `calm share ${unlifted[0]!.toFixed(3)}`)
  check('pixels at and above varianceLuma keep their variance as it is', varianceGain(k.varianceLuma, k.varianceLuma) === 1 && varianceGain(0.9, k.varianceLuma) === 1)
  check('the lift stops growing near black', varianceGain(DARKEST_LUMA / 10, k.varianceLuma) === varianceGain(DARKEST_LUMA, k.varianceLuma))
  const shader = readFileSync('app/engine/render/passes/kuwahara.ts', 'utf8')
  check('the Kuwahara lifts both the sector variance and the upsample edge', /mul\(variance\)\.mul\(gain\)/.test(shader) && /dot\(miss, miss\)\.mul\(gain\)/.test(shader))
}


{
  // The colour script key's own grade: neutral leaves the grade as it was, contrast spreads values, saturation stays under the ceiling.
  const samples: [number, number, number][] = [[0.05, 0.08, 0.04], [0.3, 0.45, 0.12], [0.6, 0.62, 0.7], [0.2, 0.35, 0.8], [0.9, 0.88, 0.85]]
  check('a neutral key grade changes nothing', samples.every((c) => gouacheGrade(...c, FRAME_LOOK.grade).every((v, i) => v === gouacheGrade(...c, FRAME_LOOK.grade, NEUTRAL_KEY_GRADE)[i])))
  const L = (c: [number, number, number]): number => linearToOklab(...c).L
  const dark = samples[0]!
  const light = samples[4]!
  const spread = { ...NEUTRAL_KEY_GRADE, contrast: 1.2 }
  check('key contrast darkens the darks and lightens the lights',
    L(gouacheGrade(...dark, FRAME_LOOK.grade, spread)) < L(gouacheGrade(...dark, FRAME_LOOK.grade)) && L(gouacheGrade(...light, FRAME_LOOK.grade, spread)) > L(gouacheGrade(...light, FRAME_LOOK.grade)))
  const vivid = { ...NEUTRAL_KEY_GRADE, saturation: 1.6, greenSaturation: 1.6 }
  const most = Math.max(...samples.map((c) => chroma(...gouacheGrade(...c, FRAME_LOOK.grade, vivid))))
  check('a strong key saturation still stays under the chroma ceiling', most < CHROMA_CEILING + 1e-3, most.toFixed(3))
  check('every key grades with restraint', COLOR_KEYS.every((k) => Math.abs(k.saturation - 1) <= 0.1 && Math.abs(k.contrast - 1) <= 0.1 && Math.abs(k.greenSaturation - 1) <= 0.15 && Math.abs(k.greenValue - 1) <= 0.1))
}

if (failed) {
  console.log(`\n${failed} failed`)
  process.exit(1)
}
console.log('\nall passed')
