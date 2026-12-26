/**
 * The gouache colour rules hold together: every range is well formed, the
 * train stays the most saturated colour, no shadow is black, and shadows on
 * snow, the valley floor and clouds are cool.
 *
 *   npx tsx scripts/tests/painterly-palette.test.ts
 */
import { AERIAL, CHROMA_CEILING, DARKEST, GOLDEN, KEY_TARGETS, NIGHT_DARKEST, SHADOW_HUE, SURFACES, TRAIN_RED, WINTER_STEPS, WINTER_TARGETS, type ColourRule } from '../../app/engine/painterly/look/palette'
import { COLOR_KEYS } from '../../app/engine/lighting/color-script'

let failed = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `  ${detail}` : ''}`)
}

const rules: [string, ColourRule][] = [...Object.entries(SURFACES), ...Object.entries(GOLDEN).map(([k, v]) => [`golden ${k}`, v] as [string, ColourRule])]

for (const [name, r] of [...rules, ['train red', TRAIN_RED] as [string, ColourRule]]) {
  const ok = r.L[0] >= 0 && r.L[0] < r.L[1] && r.L[1] <= 1 && r.C[0] >= 0 && r.C[0] < r.C[1] && r.h[0] < r.h[1] && r.h[1] - r.h[0] <= 360
  check(`${name}: ranges are well formed`, ok, `L ${r.L.join('..')} C ${r.C.join('..')} h ${r.h.join('..')}`)
}

const mostSaturated = Math.max(...rules.map(([, r]) => r.C[1]))
check('nothing but the train passes the chroma ceiling', mostSaturated <= CHROMA_CEILING, `highest ${mostSaturated}`)
check('the train is more saturated than the ceiling', TRAIN_RED.C[0] > CHROMA_CEILING, `train from ${TRAIN_RED.C[0]}`)

const darkest = Math.min(...rules.map(([, r]) => r.L[0]))
check(`no colour goes below the darkest shadow (${DARKEST})`, darkest >= DARKEST, `darkest ${darkest}`)

for (const [name, r] of [['snow shade', SURFACES.snowShade], ['golden valley shade', GOLDEN.valleyShade], ['golden cloud shade', GOLDEN.cloudShade]] as [string, ColourRule][]) {
  check(`${name} is cool (hue within ${SHADOW_HUE.join('..')})`, r.h[0] >= SHADOW_HUE[0] && r.h[1] <= SHADOW_HUE[1], `h ${r.h.join('..')}`)
}

check('distance lifts and fades', AERIAL.lift > 0 && AERIAL.fade > 0 && AERIAL.towardHue >= 200 && AERIAL.towardHue <= 260)

{
  // The mood of each key as targets: one set per key, sane, never over-saturated, warm light against cool shade.
  const names = Object.keys(KEY_TARGETS)
  check('a target set for each of the eight keys', names.length === COLOR_KEYS.length && COLOR_KEYS.every((key) => names.includes(key.name)), names.join(' '))
  const mid = (r: readonly [number, number]): number => (r[0] + r[1]) / 2
  const inHue = (h: number, r: readonly [number, number]): boolean => [h, h + 360].some((x) => x >= r[0] && x <= r[1])
  const lab = (r: ColourRule): [number, number, number] => {
    const h = (mid(r.h) * Math.PI) / 180
    return [mid(r.L), mid(r.C) * Math.cos(h), mid(r.C) * Math.sin(h)]
  }
  const distance = (a: ColourRule, b: ColourRule): number => Math.hypot(...lab(a).map((v, i) => v - lab(b)[i]!))
  for (const key of COLOR_KEYS) {
    const t = KEY_TARGETS[key.name]!
    const surfaces: [string, ColourRule][] = [
      ['sky zenith', t.skyZenith], ['sky horizon', t.skyHorizon], ['near haze', t.haze.near], ['middle haze', t.haze.mid], ['far haze', t.haze.far],
      ['sunlit meadow', t.meadowLit], ['meadow in shade', t.meadowShade], ['forest', t.forest], ['rock', t.rock], ['sunlit snow', t.snowLit], ['snow in shade', t.snowShade], ['lake', t.lake],
    ]
    const wellFormed = surfaces.every(([, r]) => r.L[0] >= 0 && r.L[0] < r.L[1] && r.L[1] <= 1 && r.C[0] >= 0 && r.C[0] < r.C[1] && r.h[0] < r.h[1] && r.h[1] - r.h[0] <= 360)
      && [t.sun, t.shadow].every((r) => r.C[0] >= 0 && r.C[0] < r.C[1] && r.h[0] < r.h[1])
    check(`${key.name}: ranges are well formed`, wellFormed)
    const most = Math.max(...surfaces.map(([, r]) => r.C[1]), t.sun.C[1], t.shadow.C[1])
    check(`${key.name}: nothing passes the chroma ceiling`, most <= CHROMA_CEILING, `highest ${most}`)
    const land = surfaces.filter(([name]) => !name.startsWith('sky'))
    const floor = key.night >= 0.25 ? NIGHT_DARKEST : DARKEST
    const darkest = Math.min(...land.map(([, r]) => r.L[0]))
    check(`${key.name}: no land below ${floor}, so it stays readable`, darkest >= floor, `darkest ${darkest}`)
    check(`${key.name}: haze layers grow paler with distance`, mid(t.haze.near.L) < mid(t.haze.mid.L) && mid(t.haze.mid.L) < mid(t.haze.far.L))
    check(`${key.name}: the far layer is nearer the horizon sky than the near one`, distance(t.haze.far, t.skyHorizon) < distance(t.haze.near, t.skyHorizon),
      `${distance(t.haze.far, t.skyHorizon).toFixed(3)} against ${distance(t.haze.near, t.skyHorizon).toFixed(3)}`)
    check(`${key.name}: snow in shade is cool and darker than sunlit snow`, t.snowShade.h[0] >= 230 && t.snowShade.h[1] <= 310 && mid(t.snowShade.L) < mid(t.snowLit.L))
    check(`${key.name}: shade light is cool`, t.shadow.h[0] >= 200 && t.shadow.h[1] <= 320, `h ${t.shadow.h.join('..')}`)
    if (key.night < 0.5) check(`${key.name}: the sun is warm`, t.sun.h[0] >= 20 && t.sun.h[1] <= 100, `h ${t.sun.h.join('..')}`)
    else check(`${key.name}: the moon and sky light are cool`, t.sun.h[0] >= 220 && t.sun.h[1] <= 300, `h ${t.sun.h.join('..')}`)
  }
  for (const name of ['morning', 'noon', 'afternoon']) {
    const meadow = KEY_TARGETS[name]!.meadowLit
    check(`${name}: sunlit meadow is yellow-green, never emerald`, meadow.h[0] >= 100 && meadow.h[1] <= 130 && meadow.C[1] <= 0.115 && inHue(121, meadow.h), `h ${meadow.h.join('..')} C to ${meadow.C[1]}`)
    check(`${name}: the sky is deeper overhead than at the horizon`, mid(KEY_TARGETS[name]!.skyZenith.L) < mid(KEY_TARGETS[name]!.skyHorizon.L) && mid(KEY_TARGETS[name]!.skyZenith.C) > mid(KEY_TARGETS[name]!.skyHorizon.C))
  }
  check('alpenglow: the high snow is warm at golden hour and sunset', ['golden', 'sunset'].every((name) => KEY_TARGETS[name]!.snowLit.h[1] <= 60 && KEY_TARGETS[name]!.snowLit.C[0] >= 0.04))
  check('dawn: the first light on the peaks is pale gold', inHue(65, KEY_TARGETS.dawn!.snowLit.h) && KEY_TARGETS.dawn!.snowLit.C[1] <= 0.07)
}

{
  // Winter: a value plan of warm lit snow, violet shade, darker rock and dark forest, never over-saturated.
  const mid = (r: readonly [number, number]): number => (r[0] + r[1]) / 2
  for (const [moment, t] of Object.entries(WINTER_TARGETS)) {
    const all = Object.entries(t) as [string, ColourRule][]
    check(`winter ${moment}: ranges are well formed`, all.every(([, r]) => r.L[0] >= 0 && r.L[0] < r.L[1] && r.L[1] <= 1 && r.C[0] >= 0 && r.C[0] < r.C[1] && r.h[0] < r.h[1] && r.h[1] - r.h[0] <= 360))
    const most = Math.max(...all.map(([, r]) => r.C[1]))
    check(`winter ${moment}: nothing passes the chroma ceiling`, most <= CHROMA_CEILING, `highest ${most}`)
    check(`winter ${moment}: no land below ${DARKEST}`, Math.min(...all.map(([, r]) => r.L[0])) >= DARKEST)
    check(`winter ${moment}: snow in shade is blue-violet`, t.snowShade.h[0] >= 240 && t.snowShade.h[1] <= 300)
    const shadeStep = moment === 'snowfall' ? WINTER_STEPS.snowfallShade : WINTER_STEPS.shade
    check(`winter ${moment}: lit snow over its shade by at least ${shadeStep}`, mid(t.snowLit.L) - mid(t.snowShade.L) >= shadeStep, `${(mid(t.snowLit.L) - mid(t.snowShade.L)).toFixed(3)}`)
    check(`winter ${moment}: rock a clear step under the snow's shade`, mid(t.snowShade.L) - mid(t.rock.L) >= WINTER_STEPS.rock, `${(mid(t.snowShade.L) - mid(t.rock.L)).toFixed(3)}`)
    check(`winter ${moment}: forest the darkest mass`, mid(t.rock.L) - mid(t.forest.L) >= WINTER_STEPS.forest, `${(mid(t.rock.L) - mid(t.forest.L)).toFixed(3)}`)
    check(`winter ${moment}: the distance paler than the forest and cool`, mid(t.farRidge.L) > mid(t.forest.L) + 0.25 && t.farRidge.h[0] >= 220)
    check(`winter ${moment}: a frozen lake reads as snow, not water`, t.lake.L[0] >= 0.7 && t.lake.C[1] <= 0.05)
  }
  for (const moment of ['morning', 'noon', 'lowSun'] as const) {
    const lit = WINTER_TARGETS[moment].snowLit
    check(`winter ${moment}: sunlit snow is warm white`, lit.h[0] >= 30 && lit.h[1] <= 100, `h ${lit.h.join('..')}`)
  }
  check('winter: the low sun turns the snow warmer than noon', mid(WINTER_TARGETS.lowSun.snowLit.C) > mid(WINTER_TARGETS.noon.snowLit.C) && WINTER_TARGETS.lowSun.snowLit.h[1] < WINTER_TARGETS.noon.snowLit.h[1])
  check('winter: snowfall is a cool blue-white', WINTER_TARGETS.snowfall.snowLit.h[0] >= 200)
}

console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
