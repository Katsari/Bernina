import { Color, ShaderMaterial, Vector2, Vector3, Vector4, type PerspectiveCamera, type Texture } from 'three'
import { TONE_KNEE } from '../../engine/render-plan'
import { addLookUniforms, LOOK_PARS } from './look'

const FINISH_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = position.xy * 0.5 + 0.5;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

/**
 * Ultra only, behind defines, so High's program does not change. The AO blur
 * weights each texel by depth so it stays off silhouettes; the tone curve
 * (`toneCurve` in `render-plan.ts`) scales by the largest channel so hues hold.
 */
const ULTRA_PARS = /* glsl */ `
  #ifdef ULTRA_AO
    uniform sampler2D tAO;
    uniform sampler2D tDepth;
    uniform vec2 uAOTexel;
    uniform vec2 uNearFar;
    uniform vec3 uAOTint;
    float ultraViewZ(vec2 uv) {
      float d = texture2D(tDepth, uv).r * 2.0 - 1.0;
      return 2.0 * uNearFar.x * uNearFar.y / (uNearFar.y + uNearFar.x - d * (uNearFar.y - uNearFar.x));
    }
    float ultraOcclusion(vec2 uv) {
      float z = ultraViewZ(uv);
      // The AO pass writes none past 450 m, and a nearer tap weighs under 1e-5 out here.
      if (z > 600.0) return 0.0;
      float sum = 0.0;
      float weight = 1e-4;
      for (int y = -1; y <= 1; y++) {
        for (int x = -1; x <= 1; x++) {
          vec2 s = texture2D(tAO, uv + vec2(float(x), float(y)) * uAOTexel).rg;
          float w = exp(-abs(s.g - z) / (0.02 * z + 0.15));
          sum += s.r * w;
          weight += w;
        }
      }
      return sum / weight;
    }
  #endif
  #ifdef ULTRA_TONE
    vec3 ultraTone(vec3 c) {
      float m = max(max(c.r, c.g), c.b);
      if (m <= ${TONE_KNEE.toFixed(3)}) return c;
      float room = ${(1 - TONE_KNEE).toFixed(3)};
      float t = ${TONE_KNEE.toFixed(3)} + room * (1.0 - exp(-(m - ${TONE_KNEE.toFixed(3)}) / room));
      c *= t / m;
      return mix(c, vec3(t), 0.5 * smoothstep(1.0, 3.0, m));
    }
  #endif
`

/** The sky dome writes alpha 0 where it shows open sky, so ridges, trees and clouds break the blur into rays. */
const SHAFT_PARS = /* glsl */ `
  // xy: the sun on screen, 0 to 1, may lie off it; z: strength, 0 off; w: width over height.
  uniform vec4 uShafts;
  uniform vec3 uLookSunColor;
  vec3 lightShafts(vec2 uv) {
    vec2 toSun = uShafts.xy - uv;
    vec2 stride = toSun * (0.8 / float(SHAFT_TAPS));
    // A different start per pixel turns the tap banding into fine grain;
    // white noise, since a patterned noise shows as a mesh at this stride.
    vec3 h = fract(vec3(gl_FragCoord.xyx) * vec3(0.1031, 0.103, 0.0973));
    h += dot(h, h.yzx + 33.33);
    float jitter = fract((h.x + h.y) * h.z);
    vec2 p = uv + stride * jitter;
    float open = 0.0;
    float weight = 1.0;
    float total = 0.0;
    for (int i = 0; i < SHAFT_TAPS; i++) {
      open += (1.0 - textureLod(tScene, p, 4.0).a) * weight;
      total += weight;
      weight *= 0.85;
      p += stride;
    }
    open = smoothstep(0.1, 0.9, open / total);
    vec2 fromSun = -toSun * vec2(uShafts.w, 1.0);
    float reach = 1.0 - smoothstep(0.0, 1.25, length(fromSun));
    // A smooth ridge alone blurs into a glow; bands of haze around the sun
    // break it into separate rays, as the painted ones are.
    float angle = atan(fromSun.y, fromSun.x) / 6.2831853;
    vec4 n = texture2D(uLookNoise, vec2(angle * 3.0, 0.37));
    float bands = n.b * 0.6 + n.a * 0.4;
    float rays = mix(0.25, 1.35, smoothstep(0.3, 0.75, bands));
    float behind = mix(0.3, 1.0, textureLod(tScene, uv, 2.0).a);
    return uLookSunColor * (open * rays * reach * sqrt(reach) * behind * uShafts.z);
  }
`

const FINISH_FRAGMENT = /* glsl */ `
  uniform sampler2D tScene;
  uniform vec2 uTexel;
  uniform vec2 uBloom;
  varying vec2 vUv;
  ${LOOK_PARS}
  ${ULTRA_PARS}
  ${SHAFT_PARS}

  vec3 bright(vec2 uv, float lod) {
    vec3 c = textureLod(tScene, uv, lod).rgb;
    #ifdef ULTRA_HDR
      // The Ultra target keeps light over 1 and under 0; bloom from the
      // clipped value so it glows like High.
      c = clamp(c, 0.0, 1.0);
    #endif
    return max(c - uBloom.x, 0.0);
  }

  void main() {
    // The frame is stored sRGB-encoded and comes back linear here.
    vec3 c = texture2D(tScene, vUv).rgb;
    #ifdef ULTRA_HDR
      c = max(c, vec3(0.0));
    #endif
    #ifdef ULTRA_AO
      c *= mix(vec3(1.0), uAOTint, ultraOcclusion(vUv));
    #endif
    // Light bloom from two blurred mip levels: the bright part of each, four
    // taps apiece, so the sun and lit snow glow softly without a blur chain.
    vec2 a = uTexel * 12.0;
    vec2 b = uTexel * 40.0;
    vec3 glow = bright(vUv + vec2(a.x, a.y), 3.5) + bright(vUv + vec2(-a.x, a.y), 3.5)
      + bright(vUv + vec2(a.x, -a.y), 3.5) + bright(vUv + vec2(-a.x, -a.y), 3.5);
    glow += bright(vUv + vec2(b.x, 0.0), 5.0) + bright(vUv - vec2(b.x, 0.0), 5.0)
      + bright(vUv + vec2(0.0, b.y), 5.0) + bright(vUv - vec2(0.0, b.y), 5.0);
    c += glow * uBloom.y;
    if (uShafts.z > 0.0) c += lightShafts(vUv);
    #ifdef ULTRA_TONE
      c = ultraTone(c);
    #endif
    vec3 display = sRGBTransferOETF(vec4(c, 1.0)).rgb;
    display = lookGrade(display, uLookGrade.y, uLookGrade.w);
    display *= lookVignette(vUv, uLookGrade.z);
    display = (uLookPhoto * vec4(display, 1.0)).rgb;
    // One 8-bit step of dither against banding in the sky and snow.
    vec3 p3 = fract(vec3(gl_FragCoord.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    display += (fract((p3.x + p3.y) * p3.z) - 0.5) / 255.0;
    gl_FragColor = vec4(display, 1.0);
  }
`

/** Linear value above which a pixel blooms, and the bloom strength per tap. */
const BLOOM_THRESHOLD = 0.8
const BLOOM_STRENGTH = 0.09

/** Taps along each shaft: High stays near its frame time, Ultra draws smoother rays. */
export const SHAFT_TAPS_HIGH = 7
export const SHAFT_TAPS_ULTRA = 16
const SHAFT_GAIN = 0.4

/** @param scene The frame, an sRGB render target texture with mipmaps. */
export function createFinishMaterial(scene: Texture, ultra?: UltraFinish): ShaderMaterial {
  const material = new ShaderMaterial({
    name: ultra ? 'finish-ultra' : 'finish',
    vertexShader: FINISH_VERTEX,
    fragmentShader: FINISH_FRAGMENT,
    uniforms: {
      tScene: { value: scene },
      uTexel: { value: new Vector2(1 / 1600, 1 / 900) },
      uBloom: { value: new Vector2(BLOOM_THRESHOLD, BLOOM_STRENGTH) },
      uShafts: { value: new Vector4(0.5, 0.5, 0, 16 / 9) },
    },
    defines: { SHAFT_TAPS: ultra ? SHAFT_TAPS_ULTRA : SHAFT_TAPS_HIGH },
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  })
  addLookUniforms(material.uniforms)
  if (ultra) {
    material.defines.ULTRA_HDR = ''
    Object.assign(material.uniforms, {
      tAO: { value: ultra.ao },
      tDepth: { value: ultra.depth },
      uAOTexel: { value: new Vector2(1 / 800, 1 / 450) },
      uNearFar: { value: new Vector2(0.5, 80000) },
      uAOTint: { value: new Color(AO_TINT) },
    })
  }
  return material
}

export interface UltraFinish {
  depth: Texture
  ao: Texture
}

/**
 * What full occlusion multiplies the frame by, linear: darker in red than in
 * blue, so occluded corners fall toward the cool shade colour, not grey.
 */
const AO_TINT = 0x6f86b0

export function setUltraFinish(material: ShaderMaterial, ao: boolean, tone: boolean): void {
  const defines = material.defines
  if (('ULTRA_AO' in defines) === ao && ('ULTRA_TONE' in defines) === tone) return
  if (ao) defines.ULTRA_AO = ''
  else delete defines.ULTRA_AO
  if (tone) defines.ULTRA_TONE = ''
  else delete defines.ULTRA_TONE
  material.needsUpdate = true
}

const toSunScratch = new Vector3()
const forwardScratch = new Vector3()

/**
 * Fades the shafts as the sun leaves the view, since the blur needs the sun ahead.
 *
 * @param strength From `shaftStrength` in `render-plan.ts`; 0 turns the block off.
 */
export function aimShafts(material: ShaderMaterial, camera: PerspectiveCamera, toSun: Vector3, strength: number): void {
  const shafts = material.uniforms.uShafts!.value as Vector4
  if (strength <= 0) {
    shafts.z = 0
    return
  }
  camera.getWorldDirection(forwardScratch)
  const facing = forwardScratch.dot(toSun)
  if (facing <= 0.05) {
    shafts.z = 0
    return
  }
  const ndc = toSunScratch.copy(toSun).multiplyScalar(1000).add(camera.position).project(camera)
  const off = Math.max(Math.abs(ndc.x), Math.abs(ndc.y))
  const fade = smoothstep(0.05, 0.3, facing) * (1 - smoothstep(1.1, 1.9, off))
  shafts.set(ndc.x * 0.5 + 0.5, ndc.y * 0.5 + 0.5, strength * fade * SHAFT_GAIN, camera.aspect)
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1)
  return t * t * (3 - 2 * t)
}

/**
 * Scalable ambient obscurance (McGuire 2012), 12 taps on a spiral at half
 * resolution. Out: occlusion in red, view depth in metres in green.
 */
const AO_FRAGMENT = /* glsl */ `
  uniform sampler2D tDepth;
  uniform vec2 uTexel;
  uniform vec2 uNearFar;
  uniform vec2 uTanHalf;
  uniform float uStrength;
  varying vec2 vUv;

  float viewZ(vec2 uv) {
    float d = texture2D(tDepth, uv).r * 2.0 - 1.0;
    return 2.0 * uNearFar.x * uNearFar.y / (uNearFar.y + uNearFar.x - d * (uNearFar.y - uNearFar.x));
  }
  vec3 viewPos(vec2 uv) {
    float z = viewZ(uv);
    return vec3((uv * 2.0 - 1.0) * uTanHalf * z, -z);
  }

  void main() {
    vec3 p = viewPos(vUv);
    float z = -p.z;
    float fade = 1.0 - smoothstep(180.0, 450.0, z);
    if (fade <= 0.0) {
      gl_FragColor = vec4(0.0, z, 0.0, 1.0);
      return;
    }
    // The nearer neighbour on each axis, so the normal does not bend across a silhouette.
    vec3 right = viewPos(vUv + vec2(uTexel.x, 0.0)) - p;
    vec3 left = p - viewPos(vUv - vec2(uTexel.x, 0.0));
    vec3 up = viewPos(vUv + vec2(0.0, uTexel.y)) - p;
    vec3 down = p - viewPos(vUv - vec2(0.0, uTexel.y));
    vec3 n = normalize(cross(abs(right.z) < abs(left.z) ? right : left, abs(up.z) < abs(down.z) ? up : down));

    float radius = clamp(1.2 + z * 0.012, 1.2, 4.0);
    float r2 = radius * radius;
    vec2 reach = min(radius / (2.0 * uTanHalf * z), vec2(0.08));
    // Four spiral angles in a 2 by 2 pattern, averaged away by the finishing pass's 3 by 3 blur.
    ivec2 cell = ivec2(gl_FragCoord.xy) & 1;
    float spin = float(cell.x + 2 * cell.y) * 1.5708 + 0.39;
    float sum = 0.0;
    for (int i = 0; i < 12; i++) {
      float a = (float(i) + 0.5) / 12.0;
      float angle = a * 43.98 + spin;
      vec3 v = viewPos(vUv + vec2(cos(angle), sin(angle)) * a * reach) - p;
      float vv = dot(v, v);
      float f = max(r2 - vv, 0.0);
      sum += f * f * f * max((dot(v, n) - 0.03 * radius) / (vv + 0.01 * r2), 0.0);
    }
    float occlusion = clamp(sum / (r2 * r2 * r2) * (5.0 / 12.0), 0.0, 1.0);
    gl_FragColor = vec4(occlusion * uStrength * fade, z, 0.0, 1.0);
  }
`

const AO_STRENGTH = 0.55

export function createAOMaterial(depth: Texture): ShaderMaterial {
  return new ShaderMaterial({
    name: 'ultra-ao',
    vertexShader: FINISH_VERTEX,
    fragmentShader: AO_FRAGMENT,
    uniforms: {
      tDepth: { value: depth },
      uTexel: { value: new Vector2(1 / 1600, 1 / 900) },
      uNearFar: { value: new Vector2(0.5, 80000) },
      uTanHalf: { value: new Vector2(1, 1) },
      uStrength: { value: AO_STRENGTH },
    },
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  })
}
