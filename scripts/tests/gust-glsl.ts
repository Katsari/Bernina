/**
 * Runs the gust field's GLSL (`WIND_PARS` in `materials/wind.ts`) in
 * JavaScript, taken from a compiled shader, so a test checks the code the GPU
 * runs rather than a copy of it. `windGustAt` is scalar float code, which
 * maps one to one onto JavaScript numbers; its one texture read,
 * `windTexel`, is emulated here on the look noise's own bytes, bilinear and
 * repeating like the GPU at mip level 0.
 */
import { getLookNoise } from '../../app/engine-webgl/materials/look'

const GLSL_LIB = `
  const fract = (x) => x - Math.floor(x);
  const floor = Math.floor;
  const mod = (x, y) => x - y * Math.floor(x / y);
  const mix = (a, b, t) => a + (b - a) * t;
  const smoothstep = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };
  const step = (edge, x) => (x < edge ? 0 : 1);
  const clamp = (x, a, b) => Math.min(Math.max(x, a), b);
  const min = Math.min;
  const max = Math.max;
  const abs = Math.abs;
`

/** The look noise at (s, t) in tiles, channels 0 to 3, filtered like `textureLod(uLookNoise, uv, 0.0)`. */
function sampleNoise(s: number, t: number): [number, number, number, number] {
  const texture = getLookNoise()
  const size = texture.image.width
  const data = texture.image.data as Uint8Array
  const x = s * size - 0.5
  const y = t * size - 0.5
  const i = Math.floor(x)
  const j = Math.floor(y)
  const fx = x - i
  const fy = y - j
  const wrap = (n: number) => ((n % size) + size) % size
  const at = (a: number, b: number, c: number) => data[(wrap(b) * size + wrap(a)) * 4 + c]! / 255
  const out: [number, number, number, number] = [0, 0, 0, 0]
  for (let c = 0; c < 4; c++) {
    const top = at(i, j, c) + (at(i + 1, j, c) - at(i, j, c)) * fx
    const bottom = at(i, j + 1, c) + (at(i + 1, j + 1, c) - at(i, j + 1, c)) * fx
    out[c] = top + (bottom - top) * fy
  }
  return out
}

/** `windTexel` from `WIND_PARS`, on the emulated texture. */
function windTexel(s: number, t: number, fine: number): number {
  const c = sampleNoise(s, t)
  return c[1] + (c[1] * 0.7 + c[2] * 0.3 - c[1]) * fine
}

/** The text of a GLSL function `float name(...) { ... }` in `source`, braces matched. */
export function functionText(source: string, name: string): string {
  const start = source.indexOf(`float ${name}(`)
  if (start < 0) throw new Error(`no ${name} in the shader`)
  let depth = 0
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1)
  }
  throw new Error(`unclosed ${name}`)
}

export type GustAt = (x: number, z: number, u: number, v: number, gu: number, gv: number, strength: number) => number

/** `windGustAt` from a compiled shader's source, as a JavaScript function. */
export function gustFunction(shader: string): GustAt {
  const js = functionText(shader, 'windGustAt')
    .replace(/float\s+(\w+)\s*\(([^)]*)\)\s*\{/g, (_, name: string, params: string) => `function ${name}(${params.replace(/float\s+/g, '')}) {`)
    .replace(/\bfloat\s+/g, 'let ')
  return new Function('windTexel', `${GLSL_LIB}\n${js}\nreturn windGustAt;`)(windTexel) as GustAt
}

/**
 * A scalar GLSL function (floats in, a float out, no vectors or textures)
 * from a compiled shader's source, as a JavaScript function.
 */
export function scalarFunction(shader: string, name: string): (...args: number[]) => number {
  const js = functionText(shader, name)
    .replace(/float\s+(\w+)\s*\(([^)]*)\)\s*\{/g, (_, fn: string, params: string) => `function ${fn}(${params.replace(/float\s+/g, '')}) {`)
    .replace(/\bfloat\s+/g, 'let ')
  return new Function(`${GLSL_LIB}\n${js}\nreturn ${name};`)() as (...args: number[]) => number
}
