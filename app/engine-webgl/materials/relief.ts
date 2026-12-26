import { Color, DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, UnsignedByteType, Vector4 } from 'three'
import { palette } from '../../engine/palette'

/** True when the page asked for the plain ground, `?ground=0`, for before and after timings. */
export const reliefOff =
  new URLSearchParams((globalThis as { location?: { search: string } }).location?.search ?? '').get('ground') === '0'

export function reliefDefines(): string {
  return reliefOff ? '' : '#define LOOK_RELIEF\n'
}

let reliefTexture: DataTexture | null = null
let neutralTexture: DataTexture | null = null

/** One texel of plain ground, for programs compiled before the bake arrives. */
function getNeutral(): DataTexture {
  if (!neutralTexture) {
    neutralTexture = new DataTexture(new Uint8Array([128, 138, 51, 0]), 1, 1, RGBAFormat, UnsignedByteType)
    neutralTexture.needsUpdate = true
  }
  return neutralTexture
}

export const reliefUniforms = {
  uLookRelief: { value: null as DataTexture | null },
  /** x: world x and z of the map's north-west corner; y: one over its side in metres; z, w: unused. */
  uLookReliefMap: { value: new Vector4(0, 0, 0, 0) },
}

export function prepareReliefUniforms(): void {
  if (!reliefUniforms.uLookRelief.value) reliefUniforms.uLookRelief.value = getNeutral()
}

/**
 * @param data Four bytes per texel, row 0 at the north edge, as `relief.py` writes them.
 * @param extent Side of the square it covers, in metres, centred on the origin.
 */
export function setLookRelief(data: Uint8Array, size: number, extent: number): void {
  reliefTexture?.dispose()
  reliefTexture = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType)
  reliefTexture.magFilter = LinearFilter
  reliefTexture.minFilter = LinearMipmapLinearFilter
  reliefTexture.generateMipmaps = true
  reliefTexture.needsUpdate = true
  reliefUniforms.uLookRelief.value = reliefTexture
  reliefUniforms.uLookReliefMap.value.set(-extent / 2, 1 / extent, 0, 0)
}

export function disposeRelief(): void {
  reliefTexture?.dispose()
  reliefTexture = null
  neutralTexture?.dispose()
  neutralTexture = null
  reliefUniforms.uLookRelief.value = null
  reliefUniforms.uLookReliefMap.value.set(0, 0, 0, 0)
}

function linear(hex: number): string {
  const c = new Color(hex)
  return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`
}

function overMeadow(hex: number): string {
  const c = new Color(hex)
  const m = new Color(palette.meadow)
  const luma = m.r * 0.3 + m.g * 0.59 + m.b * 0.11
  return `vec3(${(c.r / luma).toFixed(4)}, ${(c.g / luma).toFixed(4)}, ${(c.b / luma).toFixed(4)})`
}

export const RELIEF_PARS = /* glsl */ `
  uniform sampler2D uLookRelief;
  uniform vec4 uLookReliefMap;
  // Metres the snowline test adds to the ground's elevation: snow reaches
  // further down gullies and north faces and less far on scoured ridges.
  float lookSnowLift = 0.0;
  float lookRocky = 0.0;

  // Value noise in -1 to 1 with its gradient, on a unit lattice: x value, yz d/dp.
  vec3 lookNoiseD(vec2 p) {
    vec2 i = floor(p);
    vec2 f = p - i;
    vec2 u = f * f * (3.0 - 2.0 * f);
    vec2 du = 6.0 * f * (1.0 - f);
    float a = lookHash(i);
    float b = lookHash(i + vec2(1.0, 0.0));
    float c = lookHash(i + vec2(0.0, 1.0));
    float d = lookHash(i + vec2(1.0, 1.0));
    float k1 = b - a;
    float k2 = c - a;
    float k4 = a - b - c + d;
    float v = a + k1 * u.x + k2 * u.y + k4 * u.x * u.y;
    return vec3(v * 2.0 - 1.0, du * vec2(k1 + k4 * u.y, k2 + k4 * u.x) * 2.0);
  }

  // Gradient of a ridged height 0 to 1 over the plane, per metre: sharp
  // crests about 7 m apart with finer ones 2.6 m apart, each octave fading
  // before it is smaller than a few pixels (foot: metres per pixel).
  vec2 lookRidgedD(vec2 p, float foot) {
    vec3 n1 = lookNoiseD(p / 7.0);
    float r1 = 1.0 - abs(n1.x);
    vec2 g = 2.0 * r1 * (-sign(n1.x)) * n1.yz / 7.0;
    const mat2 turn = mat2(0.8, -0.6, 0.6, 0.8);
    vec3 n2 = lookNoiseD(turn * p / 2.6 + 5.3);
    float r2 = 1.0 - abs(n2.x);
    vec2 g2 = 2.0 * r2 * (-sign(n2.x)) * (n2.yz * turn) / 2.6;
    g += g2 * 0.5 * r1 * (1.0 - smoothstep(0.2, 0.6, foot));
    return g * (1.0 - smoothstep(0.8, 2.2, foot));
  }
`

export const RELIEF_GROUND = /* glsl */ `
  float fGully = 0.0;
  float fRidge = 0.0;
  float fShut = 0.0;
  #ifdef LOOK_RELIEF
  {
    vec4 fRl = texture2D(uLookRelief, (gP - uLookReliefMap.xx) * uLookReliefMap.y);
    // Fine curvature per vertex (40 m) and broad from the bake (200 m).
    float fConvex = clamp((vTerrain.w * 2.0 - 1.0) * 0.75 + (fRl.r * 2.0 - 1.0) * 0.7, -1.0, 1.0);
    // Wide ramps bent by 100 to 400 m noise: soft painted edges, never a line.
    fRidge = smoothstep(0.05, 0.6, fConvex + (gA.g - 0.5) * 0.3);
    fGully = smoothstep(0.05, 0.6, -fConvex + (gA.r - 0.5) * 0.3);
    // Openness under about 80 degrees, full under 70: foot of a wall, deep
    // gully, narrow valley. Half the box is more open than 81 degrees.
    fShut = smoothstep(0.5, 0.25, fRl.g);
    float fWet = smoothstep(0.26, 0.52, fRl.b + fGully * 0.12 + (gMid - 0.5) * 0.12);
    float fMeadow = gGreen * smoothstep(0.12, 0.2, diffuseColor.r);

    vec4 fL = texture2D(uLookNoise, gP / 7000.0 + 0.13);
    float fWarm = smoothstep(0.32, 0.68, fL.r * 0.7 + fL.g * 0.3);
    float fLuma = dot(gCol, vec3(0.3, 0.59, 0.11));
    gCol = mix(gCol, fLuma * mix(${overMeadow(palette.meadowCool)}, ${overMeadow(palette.meadowWarm)}, fWarm), 0.4 * fMeadow);
    float fMed = gM1.r * 0.5 + gM1.g * 0.3 + gM2.g * 0.2 - 0.5;
    gCol *= 1.0 + fMed * vec3(0.24, 0.13, -0.1) * gGreen;

    float fLush = fMeadow * clamp(fWet * 0.8 + fGully * 0.45, 0.0, 1.0);
    gCol = mix(gCol, ${linear(palette.meadowLush)} * (0.88 + 0.24 * gMid), fLush * 0.6);
    float fDry = fMeadow * fRidge * (1.0 - fWet) * smoothstep(0.3, 0.62, gB.r * 0.5 + gM1.r * 0.3 + fRidge * 0.35);
    gCol = mix(gCol, uLookDry * (0.9 + 0.2 * gM1.b), fDry * 0.6);

    float fScree = smoothstep(0.16, 0.5, fRl.a + (gM1.g - 0.5) * 0.3 + (gA.b - 0.5) * 0.2)
      * max(fMeadow, 1.0 - gGreen) * (1.0 - smoothstep(0.1, 0.3, vLookVillage));
    gCol = mix(gCol, ${linear(palette.scree)} * (0.82 + 0.3 * gM2.a), fScree * 0.8);
    gGreen *= 1.0 - fScree * 0.8;

    gCol *= 1.0 + fRidge * vec3(0.09, 0.06, 0.0) - fGully * vec3(0.12, 0.09, 0.03);
    gCol *= mix(vec3(1.0), vec3(0.8, 0.86, 0.97), fShut * 0.85);

    if (gFoot < 0.12) {
      vec2 fQ = gP / 0.42;
      vec2 fC = floor(fQ);
      float fH = lookHash(fC + 17.0);
      vec2 fJ = vec2(lookHash(fC + 3.1), lookHash(fC + 7.7)) - 0.5;
      float fDot = 1.0 - smoothstep(0.15, 0.42, length(fract(fQ) - 0.5 + fJ * 0.3));
      float fNearDots = (1.0 - smoothstep(0.03, 0.12, gFoot)) * gGreen;
      gCol *= 1.0 + (fH - 0.5) * 0.24 * fDot * fNearDots;
      gCol = mix(gCol, uLookDry * 1.15, step(0.94, fH) * fDot * fNearDots * fMeadow * 0.5);
    }

    lookRocky = clamp(1.0 - gGreen, 0.0, 1.0);
    // North is -z. Scaled by 100 m noise so the tongues differ.
    lookSnowLift = (fGully * 90.0 + fShut * 40.0 - fRidge * 50.0 + clamp(-gN.z, 0.0, 1.0) * 110.0) * (0.7 + 0.6 * gA.b);
  }
  #endif
`

export const RELIEF_NORMAL = /* glsl */ `
  #ifdef LOOK_RELIEF
  {
    // Metres per pixel, taken before the branch: derivatives are undefined inside one.
    float dFoot = length(fwidth(vLookWorld));
    float dFade = 1.0 - smoothstep(90.0, 280.0, length(vLookWorld - cameraPosition));
    if (dFade > 0.0 && dFoot < 2.2) {
      vec3 dN = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
      // Height of the bump in metres: rock is carved, grass barely lumpy.
      // A stronger bump on grass reads as wind-blown sand.
      float dAmp = mix(0.06, 1.1, lookRocky * lookRocky) * dFade * (1.0 - 0.7 * berninaSnow);
      vec3 dW = dN * dN;
      dW *= dW;
      dW /= dW.x + dW.y + dW.z;
      vec3 dG = vec3(0.0);
      vec3 p = vLookWorld;
      if (dW.y > 0.02) {
        vec2 g = lookRidgedD(p.xz, dFoot);
        dG += dW.y * vec3(g.x, 0.0, g.y);
      }
      // On steep faces the pattern is stretched upright, so rills run down the face.
      if (dW.z > 0.02) {
        vec2 g = lookRidgedD(vec2(p.x, p.y * 0.35) + 11.0, dFoot);
        dG += dW.z * vec3(g.x, g.y * 0.35, 0.0);
      }
      if (dW.x > 0.02) {
        vec2 g = lookRidgedD(vec2(p.z, p.y * 0.35) - 7.0, dFoot);
        dG += dW.x * vec3(0.0, g.y * 0.35, g.x);
      }
      vec3 dP = normalize(dN - dAmp * (dG - dN * dot(dN, dG)));
      // The toon ramp only shows a tilt near its steps, so the direct light
      // also takes the change in the sun's cosine, more on the lit side.
      float dLit = dot(dN, uLookSun);
      diffuseColor.rgb *= clamp(1.0 + 0.8 * (dot(dP, uLookSun) - dLit) * (0.35 + 0.65 * smoothstep(-0.1, 0.3, dLit)), 0.6, 1.4);
      normal = normalize((viewMatrix * vec4(dP, 0.0)).xyz);
    }
  }
  #endif
`
