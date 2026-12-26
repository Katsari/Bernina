/**
 * The gouache surface colours (`look/surfaces.ts`) fall inside their colour
 * rules (`look/palette.ts`) as display colours, and the ones without a rule
 * stay under the chroma ceiling and above the darkest shadow.
 *
 *   npx tsx scripts/tests/painterly-surfaces.test.ts
 */
import { CHROMA_CEILING, DARKEST, SURFACES, TRAIN_RED, type ColourRule } from '../../app/engine/painterly/look/palette'
import { SURFACES_LOOK, SURFACE_COLOUR_RULES, type SurfaceColour } from '../../app/engine/painterly/look/surfaces'
import { applyLookSet } from '../../app/engine/painterly/look/overrides'

let failed = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `  ${detail}` : ''}`)
}

/** Display sRGB '#rrggbb' to OKLab lightness, chroma and hue in degrees (Ottosson's matrices). */
function oklch(colour: string): { L: number; C: number; h: number } {
  const hex = Number.parseInt(colour.slice(1), 16)
  const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  const r = linear(((hex >> 16) & 255) / 255)
  const g = linear(((hex >> 8) & 255) / 255)
  const b = linear((hex & 255) / 255)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return { L, C: Math.hypot(A, B), h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 }
}

function inHue(h: number, [from, to]: readonly [number, number]): boolean {
  return (h >= from && h <= to) || (h + 360 >= from && h + 360 <= to)
}

const f = (n: number) => n.toFixed(3)

for (const [name, colour] of Object.entries(SURFACES_LOOK.colours)) {
  const rule = SURFACE_COLOUR_RULES[name as SurfaceColour]
  check(`${name}: a '#rrggbb' colour`, /^#[0-9a-f]{6}$/i.test(colour), colour)
  const c = oklch(colour)
  const seen = `L ${f(c.L)} C ${f(c.C)} h ${c.h.toFixed(0)}`
  if (rule === null) {
    check(`${name}: no rule, under the chroma ceiling and above the darkest shadow`, c.C <= CHROMA_CEILING && c.L >= DARKEST, seen)
    continue
  }
  const r: ColourRule | undefined = rule === 'TRAIN_RED' ? TRAIN_RED : SURFACES[rule as keyof typeof SURFACES]
  if (!r) {
    check(`${name}: rule ${rule} is in palette.ts`, false)
    continue
  }
  // A grey has no hue to speak of; its hue is not held to the rule.
  const hueOk = c.C < 0.012 || inHue(c.h, r.h)
  const ok = c.L >= r.L[0] && c.L <= r.L[1] && c.C >= r.C[0] && c.C <= r.C[1] && hueOk
  check(`${name} inside ${rule}`, ok, `${seen}; rule L ${r.L.join('..')} C ${r.C.join('..')} h ${r.h.join('..')}`)
}

{
  const snow = oklch(SURFACES_LOOK.colours.snow)
  check('snow in sun is a warm white', snow.L >= 0.92 && snow.C <= 0.02 && snow.h >= 50 && snow.h <= 110, `L ${f(snow.L)} C ${f(snow.C)} h ${snow.h.toFixed(0)}`)
  const ice = oklch(SURFACES_LOOK.colours.lakeIce)
  check('swept lake ice is a pale grey-blue under the snow', ice.L < snow.L - 0.05 && ice.L > 0.7 && ice.C <= 0.04 && inHue(ice.h, [220, 270]), `L ${f(ice.L)} C ${f(ice.C)} h ${ice.h.toFixed(0)}`)
}

// `?lookSet=` sets look numbers for one shot and the next shot starts from the look file again.
{
  const bend = SURFACES_LOOK.rock.planeBend
  const set = applyLookSet('?lookSet=surfaces.rock.planeBend:0,surfaces.rock.colours:1,surfaces.nothing.here:2,surfaces.brush.colour:x')
  const applied = SURFACES_LOOK.rock.planeBend === 0
  applyLookSet('?time=noon')
  check('lookSet sets known numbers only, and the next shot restores them', applied && set.join() === 'surfaces.rock.planeBend' && SURFACES_LOOK.rock.planeBend === bend, `set ${set.join()}`)
}

console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
