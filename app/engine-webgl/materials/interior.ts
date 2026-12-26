/**
 * Materials for the cable car interiors and the reference engine's train
 * interiors. The surface kinds are in `engine/train/interiors/surfaces.ts`.
 */
import { Color, type Matrix4, type MeshToonMaterial } from 'three'
import { createToonMaterial } from './'
import { addGlassUniforms, GLASS_FRAGMENT, GLASS_FRAGMENT_PARS, glassSky } from './glass'
import { palette } from '../../engine/palette'
import { MAX_SEGMENTS, SEGMENT_ATTRIBUTE, SURFACE, SURFACE_ATTRIBUTE } from '../../engine/train/interiors/surfaces'
import { addTunnelLightUniform, TUNNEL_INTERIOR_GLASS, TUNNEL_INTERIOR_LIGHT, TUNNEL_LIGHT_PARS } from '../tunnels/light'

export { MAX_SEGMENTS, SEGMENT_ATTRIBUTE, SURFACE, SURFACE_ATTRIBUTE }

const PATTERN_PARS = /* glsl */ `
  varying float vSurface;
  varying vec3 vInteriorLocal;
  varying vec3 vInteriorNormal;
  uniform vec3 uThreadWarm;
  uniform vec3 uThreadPale;
  uniform vec3 uThreadCool;
  uniform vec3 uLampLit;
  uniform vec3 uLineRed;
  uniform vec3 uLineBlue;
  float interiorLine(float v, float width) {
    float f = abs(fract(v) - 0.5) * 2.0;
    return smoothstep(1.0 - width, 1.0, f);
  }
  float interiorHash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
`

const PATTERN = /* glsl */ `
  {
    vec3 q = vInteriorLocal;
    if (vSurface > 0.5 && vSurface < 1.5) {
      float across = q.x * 9.0;
      float up = (q.y + q.z) * 9.0;
      float coolAcross = interiorLine(across, 0.1);
      float coolUp = interiorLine(up * 1.6, 0.14);
      float dash = interiorLine(up * 1.6, 0.1) * step(0.55, fract(across * 2.0));
      float weave = 0.965 + 0.035 * sin(q.x * 190.0) * sin((q.y + q.z) * 190.0);
      diffuseColor.rgb *= weave;
      diffuseColor.rgb = mix(diffuseColor.rgb, uThreadCool, max(coolAcross * 0.35, coolUp * 0.5));
      diffuseColor.rgb = mix(diffuseColor.rgb, uThreadWarm, dash * 0.45);
    } else if (vSurface > 1.5 && vSurface < 2.5) {
      float seam = interiorLine((q.y + q.z) * 5.5, 0.08);
      diffuseColor.rgb *= 1.0 - 0.14 * seam;
    } else if (vSurface > 2.5 && vSurface < 3.5) {
      float fleck = interiorHash(floor(q.xz * 34.0));
      diffuseColor.rgb *= 0.95 + 0.08 * step(0.82, fleck);
    } else if (vSurface > 4.5 && vSurface < 5.5) {
      float stripe = interiorLine(q.x * 6.0, 0.25);
      diffuseColor.rgb *= 0.93 + 0.1 * stripe;
    } else if (vSurface > 5.5 && vSurface < 6.5) {
      vec2 cell = fract(vec2(q.x, q.z) * 22.0) - 0.5;
      float hole = 1.0 - smoothstep(0.12, 0.2, length(cell));
      diffuseColor.rgb *= 1.0 - 0.18 * hole;
    } else if (vSurface > 7.5 && vSurface < 8.5) {
      float flatFace = step(0.6, abs(vInteriorNormal.y));
      float across = mix(q.y, q.x, flatFace) * 26.0;
      float stripe = interiorLine(across, 0.16);
      diffuseColor.rgb *= 0.97 + 0.03 * sin(q.x * 210.0 + q.y * 170.0);
      diffuseColor.rgb = mix(diffuseColor.rgb, uThreadPale, stripe * 0.42);
    } else if (vSurface > 9.5 && vSurface < 10.5) {
      float a = interiorLine((q.x * 0.9 + q.z * 0.35) * 1.4, 0.05);
      float b = interiorLine((q.x * 0.8 - q.z * 0.4) * 1.1 + 0.3, 0.05);
      float c = interiorLine((q.x * 0.5 + q.z * 0.6) * 0.9 + 0.6, 0.04);
      float fleck = interiorHash(floor(q.xz * 40.0));
      diffuseColor.rgb *= 0.94 + 0.08 * step(0.8, fleck);
      diffuseColor.rgb = mix(diffuseColor.rgb, uLineRed, a * 0.75);
      diffuseColor.rgb = mix(diffuseColor.rgb, uLineBlue, max(b, c) * 0.6);
    } else if (vSurface > 8.5 && vSurface < 9.5) {
      float groove = interiorLine(q.y * 14.0, 0.1);
      diffuseColor.rgb *= 1.0 - 0.12 * groove;
    } else if (vSurface > 6.5 && vSurface < 7.5) {
      float rib = interiorLine(q.z * 16.0, 0.3);
      diffuseColor.rgb *= 0.9 + 0.12 * rib;
    }
  }
`

function addPatternUniforms(uniforms: Record<string, { value: unknown }>): void {
  uniforms.uThreadWarm = { value: new Color(palette.wallCream) }
  uniforms.uThreadCool = { value: new Color(palette.threadBlue) }
  uniforms.uThreadPale = { value: new Color(palette.liveryWhite) }
  uniforms.uLampLit = { value: new Color(palette.litWindow) }
  uniforms.uLineRed = { value: new Color(palette.rhbRed) }
  uniforms.uLineBlue = { value: new Color(palette.grisonsBlue) }
  uniforms.uGlassNight = glassSky.night
}

/** Vertex-coloured toon material with the painted patterns and lamps. */
export function createInteriorMaterial(name: string): MeshToonMaterial {
  const material = createToonMaterial({ vertexColors: true, noise: 0.02, name })
  const previous = material.onBeforeCompile
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer)
    addPatternUniforms(shader.uniforms)
    addTunnelLightUniform(shader.uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n attribute float ${SURFACE_ATTRIBUTE};\n varying float vSurface;\n varying vec3 vInteriorLocal;\n varying vec3 vInteriorNormal;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n vSurface = ${SURFACE_ATTRIBUTE};\n vInteriorLocal = transformed;\n vInteriorNormal = objectNormal;`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PATTERN_PARS}\n uniform float uGlassNight;\n${TUNNEL_LIGHT_PARS}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${PATTERN}`)
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
         if (vSurface > 3.5 && vSurface < 4.5) totalEmissiveRadiance += uLampLit * (0.25 + 0.75 * max(uGlassNight, 1.0 - uTunnelLight));`,
      )
      .replace('#include <opaque_fragment>', `${TUNNEL_INTERIOR_LIGHT}\n#include <opaque_fragment>`)
  }
  const previousKey = material.customProgramCacheKey
  material.customProgramCacheKey = () => `${previousKey.call(material)}-interior`
  return material
}

/**
 * Glass seen from inside: nearly clear face on, reflecting the sky more at a
 * glancing angle. A window whose bit is set in `userData.dark` is drawn as
 * the dark of a tunnel wall instead.
 */
export function createInteriorGlassMaterial(name: string, faceOn = 0.22): MeshToonMaterial {
  const material = createToonMaterial({ color: palette.coachWindow, transparent: true, opacity: 1, name })
  material.depthWrite = false
  const dark = { value: new Float32Array(MAX_SEGMENTS) }
  material.userData.dark = dark
  const previous = material.onBeforeCompile
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer)
    addGlassUniforms(shader.uniforms)
    addTunnelLightUniform(shader.uniforms)
    shader.uniforms.uDarkSegments = dark
    shader.uniforms.uTunnel = { value: new Color(palette.tunnelMouth) }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n attribute float ${SEGMENT_ATTRIBUTE};\n uniform float uDarkSegments[${MAX_SEGMENTS}];\n varying float vDark;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n vDark = uDarkSegments[int(${SEGMENT_ATTRIBUTE} + 0.5)];`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n varying float vDark;\n uniform vec3 uTunnel;\n${GLASS_FRAGMENT_PARS}\n${TUNNEL_LIGHT_PARS}`)
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
         {
           float glassMask = 1.0;
           float glassLit = 0.0;
           ${GLASS_FRAGMENT}
           float paneFacing = clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0);
           diffuseColor.a = ${faceOn.toFixed(3)} + 0.5 * pow(1.0 - paneFacing, 3.0);
           ${TUNNEL_INTERIOR_GLASS}
           if (vDark > 0.5) {
             diffuseColor = vec4(uTunnel, 1.0);
             totalEmissiveRadiance = vec3(0.0);
           }
         }`,
      )
  }
  const previousKey = material.customProgramCacheKey
  material.customProgramCacheKey = () => `${previousKey.call(material)}-interior-glass-${faceOn}`
  return material
}

export interface OutsideInteriorOptions {
  name: string
  /** Metres from the camera past which the interior has faded out; 0 draws nothing. */
  range: { value: number }
  /** Warm light the interior gives off at night, as a colour times its strength. */
  glow: { value: Color }
  /** Cable car cabins: one matrix per bone and the attribute that picks it, and a bone to leave out. */
  bones?: { value: Matrix4[]; attribute: string; hidden: { value: number } }
}

/**
 * An interior seen through the glass from outside, drawn with the world: lit
 * mostly by the sky, as under a roof, glowing warm at night, and dithered
 * out toward `range`, where the glass turns back to its painted look.
 */
export function createOutsideInteriorMaterial(options: OutsideInteriorOptions): MeshToonMaterial {
  const material = createInteriorMaterial(options.name)
  const bones = options.bones
  if (bones) material.defines = { ...material.defines, CABIN_BONES: String(bones.value.length) }
  const previous = material.onBeforeCompile
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer)
    shader.uniforms.uOutsideRange = options.range
    shader.uniforms.uOutsideGlow = options.glow
    if (bones) {
      shader.uniforms.uCabinBones = bones
      shader.uniforms.uHiddenBone = bones.hidden
    }
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         #ifdef CABIN_BONES
           attribute float ${bones?.attribute ?? 'aCabinBone'};
           uniform mat4 uCabinBones[CABIN_BONES];
           uniform float uHiddenBone;
         #endif`,
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
         #ifdef CABIN_BONES
           mat4 cabinBone = uCabinBones[int(${bones?.attribute ?? 'aCabinBone'} + 0.5)];
           objectNormal = mat3(cabinBone) * objectNormal;
         #endif`,
      )
      .replace(
        '#include <project_vertex>',
        `#ifdef CABIN_BONES
           transformed = (cabinBone * vec4(transformed, 1.0)).xyz;
           // The ridden cabin's own interior is drawn by the ride; this one folds away.
           if (abs(${bones?.attribute ?? 'aCabinBone'} - uHiddenBone) < 0.5) transformed = vec3(0.0);
         #endif
         #include <project_vertex>`,
      )
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n uniform float uOutsideRange;\n uniform vec3 uOutsideGlow;`)
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
         {
           float outsideFade = 1.0 - smoothstep(uOutsideRange * 0.75, uOutsideRange, length(vViewPosition));
           float outsideDither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
           if (outsideFade <= outsideDither) discard;
         }`,
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
         // Under the roof the sun reaches in only through the windows.
         reflectedLight.directDiffuse *= 0.4;`,
      )
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n totalEmissiveRadiance += diffuseColor.rgb * uOutsideGlow;`)
  }
  const previousKey = material.customProgramCacheKey
  material.customProgramCacheKey = () => `${previousKey.call(material)}-outside-${bones ? bones.value.length : 0}`
  return material
}

/**
 * The pane of a door that stays shut: frosted, pale by day and dim at night,
 * so nothing beyond it shows.
 */
export function createFrostedGlassMaterial(name: string): MeshToonMaterial {
  const material = createToonMaterial({ color: palette.frostedGlass, noise: 0.015, name })
  const previous = material.onBeforeCompile
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer)
    addGlassUniforms(shader.uniforms)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${GLASS_FRAGMENT_PARS}`)
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
         totalEmissiveRadiance += uGlassHorizon * 0.35 * (1.0 - uGlassNight);`,
      )
  }
  const previousKey = material.customProgramCacheKey
  material.customProgramCacheKey = () => `${previousKey.call(material)}-frosted`
  return material
}
