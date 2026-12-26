/**
 * three.js casts with a plain depth material that skips our vertex hooks, so
 * each caster gets a depth material that runs its source material's hooks.
 */
import {
  DoubleSide,
  MeshDepthMaterial,
  ShaderChunk,
  ShaderLib,
  Vector3,
  type Material,
  type MeshToonMaterial,
  type WebGLProgramParametersWithUniforms,
} from 'three'

/**
 * The player's camera position, for vertex hooks that fade or thin by
 * distance to the camera: in the shadow pass `cameraPosition` is the light's.
 */
export const shadowViewer = { value: new Vector3() }

const DIRECTIONAL_SHADOW = 'directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap'
const RAMP_LIT = 'float lit = smoothstep(LOOK_RAMP_SHADE, 1.0, ramp.r);'
const TOON_DIRECT = 'void RE_Direct_Toon('

const SHADOW_RAMP = /* glsl */ `
  ramp = mix(min(ramp, vec3(LOOK_RAMP_SHADE)), ramp, lookSunLit);
  ${RAMP_LIT}`

/** Fades the shadow out over the map's outer tenth, so the covered square never shows its edge. */
const SHADOW_EDGE = /* glsl */ `
  {
    vec3 sunCoord = vDirectionalShadowCoord[ i ].xyz / vDirectionalShadowCoord[ i ].w;
    vec2 sunEdge = abs(sunCoord.xy - 0.5) * 2.0;
    lookSunLit = mix(lookSunLit, 1.0, smoothstep(0.8, 0.97, max(sunEdge.x, sunEdge.y)));
  }`

const SCREEN_NOISE = 'interleavedGradientNoise( gl_FragCoord.xy )'

/**
 * three.js turns its five PCF taps by a per-pixel noise meant for temporal
 * blending, which we do not have: shadow edges show as grain that crawls
 * whenever the shadow or the camera moves. One fixed turn keeps them still.
 */
const STEADY_SHADOW_PARS = ShaderChunk.shadowmap_pars_fragment.replaceAll(SCREEN_NOISE, '0.0')

/**
 * Makes a toon program take the sun shadow on its ramp. Call last in the
 * toon material's `onBeforeCompile`, and only when `shader.shadowMapEnabled`.
 */
export function receiveSunShadow(shader: WebGLProgramParametersWithUniforms): void {
  const begin = ShaderChunk.lights_fragment_begin
    .replace(DIRECTIONAL_SHADOW, 'lookSunLit = ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap')
    .replace(/(lookSunLit = [^;]*;)/, `$1${SHADOW_EDGE}`)
  shader.fragmentShader = shader.fragmentShader
    .replace(TOON_DIRECT, `float lookSunLit = 1.0;\n${TOON_DIRECT}`)
    .replace(RAMP_LIT, SHADOW_RAMP)
    .replace('#include <lights_fragment_begin>', begin)
    .replace('#include <shadowmap_pars_fragment>', STEADY_SHADOW_PARS)
}

/** True when this three.js build still has the lines `receiveSunShadow` rewrites. */
export function sunShadowHooksFit(toonLights: string): boolean {
  return (
    ShaderChunk.lights_fragment_begin.includes(DIRECTIONAL_SHADOW) &&
    ShaderChunk.shadowmap_pars_fragment.includes(SCREEN_NOISE) &&
    toonLights.includes(RAMP_LIT) &&
    toonLights.includes(TOON_DIRECT)
  )
}

const casters = new WeakMap<Material, MeshDepthMaterial>()

export function shadowCaster(source: MeshToonMaterial): MeshDepthMaterial {
  const known = casters.get(source)
  if (known) return known
  const depth = new MeshDepthMaterial()
  depth.name = `${source.name}-shadow`
  // The hooks assume the source's defines: vertex colours carry the terrain's
  // and trains' per-vertex data.
  depth.vertexColors = source.vertexColors
  depth.defines = { ...(source.defines ?? {}) }
  depth.onBeforeCompile = (shader, renderer) => {
    const lit = {
      ...shader,
      vertexShader: ShaderLib.toon!.vertexShader,
      fragmentShader: ShaderLib.toon!.fragmentShader,
      uniforms: shader.uniforms,
    } as WebGLProgramParametersWithUniforms
    source.onBeforeCompile(lit, renderer)
    shader.vertexShader = `uniform vec3 berninaViewer;\n${lit.vertexShader}`
      .replace(/\bcameraPosition\b/g, 'berninaViewer')
      .replace('#include <shadowmap_pars_vertex>', '')
      .replace('#include <shadowmap_vertex>', '')
    const cut = source.userData.shadowFragment
    shader.fragmentShader = typeof cut === 'string' ? cut : 'void main() { gl_FragColor = vec4(1.0); }'
    shader.uniforms.berninaViewer = shadowViewer
  }
  depth.customProgramCacheKey = () => `bernina-shadow-${source.customProgramCacheKey()}`
  // Crowns and the terrain are open surfaces with no back faces toward the
  // sun, so the default (back faces only) would drop them from the map.
  source.shadowSide = DoubleSide
  source.addEventListener('dispose', () => depth.dispose())
  casters.set(source, depth)
  return depth
}
