import {
  Color,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix3,
  Matrix4,
  RedFormat,
  RepeatWrapping,
  RGBAFormat,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
} from 'three'
import { palette } from '../../engine/palette'
import { WORLD } from '../../engine/geo'
import { ROCK_GROUND, ROCK_PARS } from './rock'
import { disposeRelief, prepareReliefUniforms, RELIEF_GROUND, RELIEF_PARS, reliefUniforms } from './relief'
import { VINEYARD_GLSL } from './vineyard'
import { addWindUniforms, WIND_GROUND, WIND_PARS } from './wind'
import { dialToHour } from '../../engine/weather/clock'
import { cumulus } from '../../engine/weather/director'

const NOISE_SIZE = 64
/** No finer than 16 cells: at 2 texels a cell, bilinear filtering draws the lattice as squares. */
const NOISE_CELLS = [4, 8, 16, 16] as const

/** World Y of the cloud layer: about 4,600 m above sea level, over the highest summit. */
export const CLOUD_Y = 4200
/** Metres of the cloud layer one repeat of the noise covers. */
export const CLOUD_TILE = 12000
/** Cloud drift speed, in metres per second, before the wind turns it. */
const CLOUD_SPEED = 9

export const BANK_MASSES = 24

function hash(i: number, j: number, k: number): number {
  let h = Math.imul(i | 0, 374761393) ^ Math.imul(j | 0, 668265263) ^ Math.imul(k | 0, 2147483647)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

function tiledNoise(u: number, v: number, cells: number, seed: number): number {
  const x = u * cells
  const y = v * cells
  const i = Math.floor(x)
  const j = Math.floor(y)
  const fx = x - i
  const fy = y - j
  const sx = fx * fx * (3 - 2 * fx)
  const sy = fy * fy * (3 - 2 * fy)
  const w = (n: number) => ((n % cells) + cells) % cells
  const a = hash(w(i), w(j), seed)
  const b = hash(w(i + 1), w(j), seed)
  const c = hash(w(i), w(j + 1), seed)
  const d = hash(w(i + 1), w(j + 1), seed)
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy
}

let noiseTexture: DataTexture | null = null

export function getLookNoise(): DataTexture {
  if (!noiseTexture) {
    const data = new Uint8Array(NOISE_SIZE * NOISE_SIZE * 4)
    for (let y = 0; y < NOISE_SIZE; y++) {
      for (let x = 0; x < NOISE_SIZE; x++) {
        for (let c = 0; c < 4; c++) {
          const n = tiledNoise((x + 0.5) / NOISE_SIZE, (y + 0.5) / NOISE_SIZE, NOISE_CELLS[c]!, 71 + c)
          data[(y * NOISE_SIZE + x) * 4 + c] = Math.round(n * 255)
        }
      }
    }
    noiseTexture = new DataTexture(data, NOISE_SIZE, NOISE_SIZE, RGBAFormat, UnsignedByteType)
    noiseTexture.wrapS = RepeatWrapping
    noiseTexture.wrapT = RepeatWrapping
    noiseTexture.magFilter = LinearFilter
    noiseTexture.minFilter = LinearMipmapLinearFilter
    noiseTexture.generateMipmaps = true
    noiseTexture.needsUpdate = true
  }
  return noiseTexture
}

export const lookUniforms = {
  uLookNoise: { value: null as DataTexture | null },
  uLookSun: { value: new Vector3(-0.45, 0.8, 0.35).normalize() },
  uLookWarm: { value: new Color(1, 1, 1) },
  uLookCool: { value: new Color(1, 1, 1) },
  uLookAmbient: { value: new Color(1, 1, 1) },
  /** Haze colour, in the drawing buffer's encoding (sRGB), like `fogColor`. */
  uLookHaze: { value: new Color(0.7, 0.8, 0.9) },
  /** x: haze per metre; y: most of the colour the haze takes; z: valley fog top, world Y; w: valley fog strength. */
  uLookAir: { value: new Vector4(1 / 12000, 0.5, 700, 0.3) },
  /** xy: cloud drift in metres; z: cover, 0 to 1; w: cloud shadow strength, 0 to 1. */
  uLookCloud: { value: new Vector4(0, 0, 0.3, 0.2) },
  /** x: baked grade amount (0 when the finishing pass grades); y: warm highlights; z: vignette; w: extra saturation. */
  uLookGrade: { value: new Vector4(1, 1, 0.2, 0.08) },
  /** Photo mode's filter on display colours, 0 to 1: rgb in, rgb out, the offset in the last column. */
  uLookPhoto: { value: new Matrix4() },
  uLookScreen: { value: new Vector2(1 / 1600, 1 / 900) },
  uLookSunColor: { value: new Color(1, 1, 1) },
  uLookCloudLit: { value: new Color(palette.cloudLit) },
  uLookCloudShade: { value: new Color(palette.cloudShade) },
  uLookDry: { value: new Color(palette.dryGrass) },
  uLookSoil: { value: new Color(palette.soil) },
  /** x: night, 0 to 1; y: sun glow strength; z: 1 when the sun is low. */
  uLookSky: { value: new Vector3(0, 1, 0) },
  uLookAlpen: { value: new Color(1, 1, 1) },
  uLookAlpenGlow: { value: new Color(0, 0, 0) },
  /** x, y: world Y where the alpenglow starts and where it is full; z: after sunset, 0 to 1, when only high ground keeps the sun. */
  uLookAlpenAlt: { value: new Vector3(0, 1, 0) },
  uLookCloudDetail: { value: 1 },
  /** Height of each mass of the far cloudbank, in its cells (7.5 degrees); negative for a gap. */
  uLookBank: { value: new Float32Array(BANK_MASSES) },
  uLookMist: { value: new Color(0.85, 0.87, 0.9) },
  uLookCloudMap: { value: null as DataTexture | null },
  /** x: one over the side of the square the cloud map covers; y: world Y the map is projected to; z: shadow strength of the cumulus; w: unused. */
  uLookCloudMapInfo: { value: new Vector4(1 / 48000, 3000, 0, 0) },
  /** x: star visibility; y: seconds, for the twinkle; z: moon glow on the sky; w: moon visibility. All 0 to 1 but y. */
  uLookNight: { value: new Vector4(0, 0, 0, 0) },
  uLookMoon: { value: new Vector3(0, 1, 0) },
  uLookMoonSun: { value: new Vector3(0, -1, 0) },
  uLookStars: { value: new Matrix3() },
  /** x: autumn, 0 to 1; y: winter, 0 to 1; z, w: unused. Summer is both 0. */
  uLookSeason: { value: new Vector4(0, 0, 0, 0) },
  /** Metres round the camera where grass blades stand; the meadow under them is drawn as shaded turf. 0 when no blades are drawn. */
  uLookTurf: { value: 0 },
  /** x: 1 under a lake's surface, 0 in the air. Under water the fog is lighter looking up toward the surface, darker looking down. */
  uLookUnder: { value: 0 },
  /** Multiplies every lit colour: above 1 while the eye is adapted to a tunnel's dark. */
  uLookExposure: { value: 1 },
  uLookVillage: { value: null as DataTexture | null },
  /** x: world x and z of the map's north-west corner; y: one over its side in metres; z: 1 once the map is set; w: unused. */
  uLookVillageMap: { value: new Vector4(0, 0, 0, 0) },
}

export type LookUniforms = typeof lookUniforms

let emptyCloudMap: DataTexture | null = null
let villageTexture: DataTexture | null = null

function getEmptyCloudMap(): DataTexture {
  if (!emptyCloudMap) {
    emptyCloudMap = new DataTexture(new Uint8Array(4), 1, 1, RGBAFormat, UnsignedByteType)
    emptyCloudMap.needsUpdate = true
  }
  return emptyCloudMap
}

export function addLookUniforms(uniforms: Record<string, { value: unknown }>): void {
  lookUniforms.uLookNoise.value = getLookNoise()
  if (!lookUniforms.uLookCloudMap.value) lookUniforms.uLookCloudMap.value = getEmptyCloudMap()
  if (!lookUniforms.uLookVillage.value) lookUniforms.uLookVillage.value = getEmptyCloudMap()
  Object.assign(uniforms, lookUniforms)
  prepareReliefUniforms()
  Object.assign(uniforms, reliefUniforms)
  addWindUniforms(uniforms)
}

/**
 * @param data Share per pixel, 0 to 255, row 0 at the north edge.
 * @param extent Side of the square it covers, in metres, centred on the origin.
 */
export function setLookVillage(data: Uint8Array, size: number, extent: number): void {
  villageTexture?.dispose()
  villageTexture = new DataTexture(data, size, size, RedFormat, UnsignedByteType)
  villageTexture.magFilter = LinearFilter
  villageTexture.minFilter = LinearFilter
  villageTexture.generateMipmaps = false
  villageTexture.needsUpdate = true
  lookUniforms.uLookVillage.value = villageTexture
  lookUniforms.uLookVillageMap.value.set(-extent / 2, 1 / extent, 1, 0)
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

export const LOOK_PARS = /* glsl */ `
  uniform sampler2D uLookNoise;
  uniform float uLookUnder;
  uniform vec3 uLookSun;
  uniform vec3 uLookWarm;
  uniform vec3 uLookCool;
  uniform vec3 uLookAmbient;
  uniform vec3 uLookHaze;
  uniform vec4 uLookAir;
  uniform vec4 uLookCloud;
  uniform vec4 uLookGrade;
  uniform mat4 uLookPhoto;
  uniform vec2 uLookScreen;
  uniform vec3 uLookDry;
  uniform vec3 uLookSoil;
  uniform vec3 uLookAlpen;
  uniform vec3 uLookAlpenAlt;
  uniform vec3 uLookAlpenGlow;
  uniform vec3 uLookMist;
  uniform sampler2D uLookCloudMap;
  uniform vec4 uLookCloudMapInfo;
  uniform vec4 uLookSeason;
  uniform float uLookTurf;
  uniform float uLookExposure;
  float lookCloudLight = 1.0;
  float lookCumulus = 0.0;
  float lookSnow = 0.0;
  float lookDrift = 0.0;
  ${VINEYARD_GLSL}

  float lookHash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
${RELIEF_PARS}
${ROCK_PARS}
${WIND_PARS}

  float lookClouds(vec2 p) {
    vec2 uv = (p + uLookCloud.xy) / ${CLOUD_TILE.toFixed(1)};
    vec4 a = texture2D(uLookNoise, uv);
    vec4 b = texture2D(uLookNoise, mat2(0.8, -0.6, 0.6, 0.8) * uv * 1.7 + 0.37);
    float v = a.r * 0.5 + a.g * 0.3 + b.b * 0.2;
    float th = mix(0.66, 0.34, uLookCloud.z);
    return smoothstep(th - 0.03, th + 0.05, v);
  }

  float lookCloudShadow(vec3 w) {
    vec2 toSun = uLookSun.xz / max(uLookSun.y, 0.2);
    vec2 p = w.xz + toSun * (${CLOUD_Y.toFixed(1)} - w.y);
    float lidWeight = smoothstep(0.45, 0.75, uLookCloud.z);
    float lid = lidWeight > 0.001 ? lidWeight * lookClouds(p) : 0.0;
    // The map holds each cloud's shadow already carried along the sun to
    // world Y 0, so one fetch serves clouds at every height.
    return 1.0 - uLookCloud.w * max(lid, lookCumulus);
  }

  // Valley fog between the camera and a world point, 0 to 1: a slab of even
  // density under a top that wanders with the noise. The share of the sight
  // line below the top is in closed form, softened over 40 m.
  float lookMist(vec3 world, float dist) {
    if (uLookAir.w < 0.001) return 0.0;
    float lo = min(cameraPosition.y, world.y);
    if (lo > uLookAir.z + 70.0) return 0.0;
    float n = texture2D(uLookNoise, (world.xz + uLookCloud.xy * 0.15) / 1800.0).g;
    float top = uLookAir.z + (n - 0.5) * 120.0;
    float hi = max(cameraPosition.y, world.y);
    float below = clamp((top + 20.0 - lo) / (hi - lo + 40.0), 0.0, 1.0);
    float density = uLookAir.w * uLookAir.w / 200.0;
    return (1.0 - exp(-dist * below * density)) * min(0.97, 0.35 + 0.75 * uLookAir.w);
  }

  vec3 lookGrade(vec3 c, float warm, float saturation) {
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c += (1.0 - smoothstep(0.0, 0.45, l)) * vec3(-0.004, 0.008, 0.03);
    c += smoothstep(0.5, 1.0, l) * warm * vec3(0.03, 0.012, -0.022);
    return clamp(mix(vec3(l), c, 1.0 + saturation), 0.0, 1.0);
  }

  float lookVignette(vec2 uv, float strength) {
    vec2 d = (uv - 0.5) * vec2(1.3, 1.0);
    return 1.0 - strength * smoothstep(0.35, 0.95, length(d));
  }

  vec3 lookAirDisplay(vec3 col, vec3 world, float depth, vec3 fogCol, float density) {
    float dist = length(world - cameraPosition);
    // Linear in distance where FogExp2 is quadratic: each ridge further out
    // takes a visibly paler blue, instead of all staying clear to 5 km and
    // then drowning together.
    float air = (1.0 - exp(-dist * uLookAir.x)) * uLookAir.y;
    col = mix(col, uLookMist, lookMist(world, dist));
    col = mix(col, uLookHaze, air);
    float fog = 1.0 - exp(-density * density * depth * depth);
    if (uLookUnder > 0.5) fogCol *= mix(0.72, 1.3, smoothstep(-0.7, 0.9, (world.y - cameraPosition.y) / max(dist, 1e-3)));
    return mix(col, fogCol, fog);
  }

  // Blended in display (sRGB) values, as three.js blends fog. A linear target
  // is encoded for the blend and decoded after.
  vec3 lookAir(vec3 col, vec3 world, float depth, vec3 fogCol, float density) {
    #ifdef LOOK_LINEAR_OUT
      // The sRGB curve takes a power, undefined below zero.
      col = sRGBTransferOETF(vec4(max(col, vec3(0.0)), 1.0)).rgb;
      fogCol = sRGBTransferOETF(vec4(fogCol, 1.0)).rgb;
    #endif
    col = lookAirDisplay(col, world, depth, fogCol, density);
    #ifdef LOOK_LINEAR_OUT
      col = sRGBTransferEOTF(vec4(col, 1.0)).rgb;
    #endif
    return col;
  }

  vec3 lookFinish(vec3 c) {
    // A float target keeps negative colour, which the bloom's mipmaps spread.
    c = max(c, vec3(0.0)) * uLookExposure;
    if (uLookGrade.x < 0.5) return c;
    c = lookGrade(c, uLookGrade.y, uLookGrade.w);
    c *= lookVignette(gl_FragCoord.xy * uLookScreen, uLookGrade.z);
    return (uLookPhoto * vec4(c, 1.0)).rgb;
  }
`

export function lookDefines(outputColorSpace: string | undefined): string {
  return outputColorSpace === 'srgb' ? '' : '#define LOOK_LINEAR_OUT\n'
}

export const LOOK_TOON_LIGHTS = /* glsl */ `
  varying vec3 vViewPosition;
  struct ToonMaterial {
    vec3 diffuseColor;
  };
  void RE_Direct_Toon(const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in ToonMaterial material, inout ReflectedLight reflectedLight) {
    vec3 ramp = getGradientIrradiance(geometryNormal, directLight.direction);
    float lit = smoothstep(LOOK_RAMP_SHADE, 1.0, ramp.r);
    vec3 tint = mix(uLookCool, uLookWarm, lit);
    float high = smoothstep(uLookAlpenAlt.x, uLookAlpenAlt.y, vLookWorld.y);
    tint *= mix(vec3(1.0), uLookAlpen, lookSnow * lit * high);
    // Just after sunset the valleys are in the earth's shadow and only the
    // peaks still hold the sun.
    tint *= mix(1.0, high, uLookAlpenAlt.z);
    vec3 irradiance = ramp * directLight.color * tint * lookCloudLight;
    reflectedLight.directDiffuse += irradiance * BRDF_Lambert(material.diffuseColor);
  }
  void RE_IndirectDiffuse_Toon(const in vec3 irradiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in ToonMaterial material, inout ReflectedLight reflectedLight) {
    reflectedLight.indirectDiffuse += irradiance * uLookAmbient * BRDF_Lambert(material.diffuseColor);
    // Around sunset the pink band of sky opposite the sun lights high snow
    // from every side, so the shaded faces of the peaks glow too.
    reflectedLight.indirectDiffuse += uLookAlpenGlow * lookSnow * smoothstep(uLookAlpenAlt.x, uLookAlpenAlt.y, vLookWorld.y) * material.diffuseColor;
  }
  #define RE_Direct RE_Direct_Toon
  #define RE_IndirectDiffuse RE_IndirectDiffuse_Toon
`

export const LOOK_VERTEX_PARS = /* glsl */ `
  varying vec3 vLookWorld;
  varying float vLookCumulus;
  uniform sampler2D uLookCloudMap;
  uniform vec4 uLookCloudMapInfo;
  uniform vec3 uLookSun;
`

/**
 * The cumulus shadow is fetched per vertex: per fragment it costs over a
 * millisecond under the foliage's overdraw on integrated graphics.
 */
export const LOOK_VERTEX = /* glsl */ `
  vec4 lookWorld = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    lookWorld = instanceMatrix * lookWorld;
  #endif
  vLookWorld = (modelMatrix * lookWorld).xyz;
  vLookCumulus = 0.0;
  if (uLookCloudMapInfo.z > 0.0) {
    vec2 lookQ = vLookWorld.xz + uLookSun.xz / max(uLookSun.y, 0.2) * (uLookCloudMapInfo.y - vLookWorld.y);
    vLookCumulus = uLookCloudMapInfo.z * texture2D(uLookCloudMap, lookQ * uLookCloudMapInfo.x + 0.5).r;
  }
`

export const LOOK_GROUND = /* glsl */ `
  {
    vec3 gN = normalize((vec4(vNormal, 0.0) * viewMatrix).xyz);
    vec3 gFacet = normalize(cross(dFdx(vLookWorld), dFdy(vLookWorld)));
    gFacet *= gFacet.y < 0.0 ? -1.0 : 1.0;
    float gGreen = clamp((diffuseColor.g - max(diffuseColor.r, diffuseColor.b)) / 0.1, 0.0, 1.0);
    vec2 gP = vLookWorld.xz;
    vec4 gA = texture2D(uLookNoise, gP / 1600.0);
    vec4 gB = texture2D(uLookNoise, mat2(0.8, -0.6, 0.6, 0.8) * gP / 2330.0 + 0.5);
    float gPatch = gA.r * 0.55 + gB.g * 0.45 - 0.5;
    vec3 gCol = diffuseColor.rgb * (1.0 + gPatch * vec3(1.5, 1.05, 0.2) * gGreen);
    // Dry grass on gentle south-facing slopes. gN is one normal per facet, so
    // every ramp on it is wide, or whole facets would switch on and off.
    float gSouth = dot(gN.xz, vec2(-0.24, 0.97));
    float gDry = smoothstep(0.0, 0.45, gSouth) * smoothstep(0.7, 0.97, gN.y) * smoothstep(0.5, 0.66, gA.g * 0.5 + gB.r * 0.5);
    gCol = mix(gCol, uLookDry * (0.95 + gPatch * 0.4), gDry * gGreen * 0.5);
    vec4 gM1 = texture2D(uLookNoise, gP / 128.0);
    vec4 gM2 = texture2D(uLookNoise, mat2(0.6, 0.8, -0.8, 0.6) * gP / 60.0);
    float gMid = gM1.b * 0.6 + gM2.a * 0.4;
    gCol *= 1.0 + (gMid - 0.5) * vec3(0.7, 0.55, 0.15) * gGreen;
    float gEdge = smoothstep(0.05, 0.35, gGreen) * (1.0 - smoothstep(0.45, 0.9, gGreen));
    float gSteep = (1.0 - smoothstep(0.55, 0.95, gN.y)) * gGreen * smoothstep(0.5, 0.62, gB.b);
    float gEdgeBreak = smoothstep(0.5, 0.68, gMid * 0.5 + gB.b * 0.5);
    gCol = mix(gCol, uLookSoil * (0.85 + gA.b * 0.3), clamp(gEdge * 0.45 * gEdgeBreak + gSteep * 0.3, 0.0, 0.6));
    float gFoot = length(fwidth(gP));
    float gNear = (1.0 - smoothstep(70.0, 150.0, length(vLookWorld - cameraPosition))) * (1.0 - smoothstep(0.12, 0.45, gFoot));
    if (gNear > 0.0) {
      // Along the fall line, one direction per facet: a direction that
      // turned across a facet would swing the far-off world origin through
      // it and smear the dabs into stripes.
      vec2 gDir = normalize(gFacet.xz + vec2(0.12, 0.05));
      vec2 gS = vec2(dot(gP, gDir), dot(gP, vec2(-gDir.y, gDir.x)));
      // Hashed, not sampled: the noise texture magnified this far shows its
      // texels as squares.
      vec2 gQ = gS / vec2(2.4, 0.8);
      float gRow = floor(gQ.y);
      gQ.x += lookHash(vec2(gRow, 7.0));
      vec2 gCell = floor(gQ);
      vec2 gF = fract(gQ) - 0.5;
      float gShape = (1.0 - smoothstep(0.2, 0.5, abs(gF.x))) * (1.0 - smoothstep(0.3, 0.5, abs(gF.y)));
      float gTone = (lookHash(gCell) - 0.5) * (0.35 + 0.65 * gShape);
      gCol *= 1.0 + gTone * gNear * vec3(0.3, 0.24, 0.08) * (0.4 + 0.6 * gGreen);
      // The meadow under the blades is the shaded turf between them, so bright tips read over it as one mass.
      float gTurf = uLookTurf > 0.0 ? gGreen * (1.0 - smoothstep(uLookTurf * 0.7, uLookTurf * 0.97, length(vLookWorld.xz - cameraPosition.xz))) : 0.0;
      gCol *= 1.0 - gTurf * vec3(0.2, 0.17, 0.1);
    }
    ${RELIEF_GROUND}
    ${ROCK_GROUND}
    ${WIND_GROUND}
    float gElev = vLookWorld.y + ${WORLD.elevationOffset.toFixed(1)};
    float gWarm = 1.0 - smoothstep(900.0, 1500.0, gElev);
    if (gWarm > 0.0) {
      float gWarmLuma = dot(gCol, vec3(0.3, 0.59, 0.11));
      gCol = mix(gCol, gWarmLuma * ${overMeadow(palette.meadowSouth)}, gWarm * gGreen * 0.55);
      gCol *= 1.0 + gWarm * (1.0 - gGreen) * vec3(0.06, 0.02, -0.06);
    }
    if (uLookSeason.x > 0.0) {
      float gLuma = dot(gCol, vec3(0.3, 0.59, 0.11));
      float gTawny = smoothstep(0.4, 0.62, gA.g * 0.45 + gB.b * 0.35 + gMid * 0.2 + gDry * 0.3 + smoothstep(1800.0, 2300.0, gElev) * 0.15);
      vec3 gAutumn = mix(gCol * vec3(1.16, 1.0, 0.7), gLuma * ${overMeadow(palette.meadowTawny)}, gTawny);
      float gHeathBand = smoothstep(1800.0, 1950.0, gElev) * (1.0 - smoothstep(2450.0, 2650.0, gElev));
      float gHeath = gHeathBand * smoothstep(0.5, 0.74, gA.b * 0.45 + gB.b * 0.25 + gM1.r * 0.2 + gM1.g * 0.1 + (1.0 - gN.y) * 0.45 - 0.1);
      vec3 gHeathCol = gLuma * mix(${overMeadow(palette.heathRust)}, ${overMeadow(palette.heathCrimson)}, smoothstep(0.5, 0.85, gB.r * 0.6 + gM1.g * 0.4));
      gAutumn = mix(gAutumn, gHeathCol, gHeath * 0.7);
      gCol = mix(gCol, gAutumn, uLookSeason.x * gGreen);
    }
    float gTerrace = (vLookWorld.y + (gM2.b - 0.5) * 0.6) / 2.4;
    float gTerracePx = fwidth(gTerrace);
    float gVine = gElev < 720.0 ? vineyardAt(vLookWorld, gElev, gN) * smoothstep(0.12, 0.2, diffuseColor.r) * gGreen * (1.0 - smoothstep(0.1, 0.3, vLookVillage)) : 0.0;
    if (gVine > 0.01) {
      float tF = fract(gTerrace);
      float tW = max(gTerracePx, 0.02);
      float tTan = sqrt(max(1.0 - gN.y * gN.y, 0.0)) / max(gN.y, 0.1);
      float tWall = clamp(0.6 * tTan / 2.4, 0.08, 0.4);
      float tIsWall = smoothstep(1.0 - tWall - tW, 1.0 - tWall + tW, tF) * (1.0 - smoothstep(1.0 - tW, 1.0, tF));
      float tFoot = smoothstep(1.0 - tWall - 0.06 - tW, 1.0 - tWall - 0.06, tF) * (1.0 - tIsWall);
      float tRow = tF / (1.0 - tWall);
      float tRowW = 0.1 + tW;
      float tVineRow = max(1.0 - smoothstep(0.1, tRowW, abs(tRow - 0.3)), 1.0 - smoothstep(0.1, tRowW, abs(tRow - 0.72)));
      vec3 tSoil = mix(${linear(palette.vineyardSoil)}, gCol, 0.35 + 0.3 * gM1.g);
      vec3 tLeaf = ${linear(palette.vine)} * (0.8 + 0.4 * gM2.a);
      tLeaf = mix(tLeaf, ${linear(palette.vineAutumn)} * (0.8 + 0.4 * gM2.g), uLookSeason.x * smoothstep(0.25, 0.6, gM1.r + 0.2));
      tLeaf = mix(tLeaf, ${linear(palette.bark)}, uLookSeason.y);
      vec3 tCol = mix(tSoil, tLeaf, tVineRow * (0.85 - 0.5 * uLookSeason.y));
      tCol = mix(tCol, tCol * 0.72, tFoot);
      tCol = mix(tCol, ${linear(palette.terraceWall)} * (0.82 + 0.3 * gM2.a), tIsWall);
      vec3 tFar = mix(mix(tSoil, tLeaf, 0.4), ${linear(palette.terraceWall)}, tWall);
      tCol = mix(tCol, tFar, smoothstep(0.12, 0.35, gTerracePx));
      gCol = mix(gCol, tCol, gVine);
    }
    if (vLookVillage > 0.12) {
      float vCore = smoothstep(0.22, 0.55, vLookVillage + (gMid - 0.5) * 0.2);
      float vGarden = smoothstep(0.55, 0.7, gM1.r * 0.7 + gM1.g * 0.3 + (1.0 - vCore) * 0.45);
      vec3 vGround = mix(${linear(palette.streetCobble)}, ${linear(palette.streetGravel)}, smoothstep(0.4, 0.6, gM2.g));
      vGround = mix(vGround, ${linear(palette.footpath)}, smoothstep(0.5, 0.7, gM2.b) * 0.7) * (0.78 + 0.16 * gM1.a);
      gCol = mix(gCol, vGround, vCore * (1.0 - vGarden) * gGreen);
    }
    diffuseColor.rgb = gCol;
  }
`

export const LOOK_PATCH = /* glsl */ `
  {
    vec2 gP = vLookWorld.xz;
    float gPatch = texture2D(uLookNoise, gP / 1600.0).r * 0.55 + texture2D(uLookNoise, mat2(0.8, -0.6, 0.6, 0.8) * gP / 2330.0 + 0.5).g * 0.45 - 0.5;
    diffuseColor.rgb *= 1.0 + gPatch * vec3(1.5, 1.05, 0.2);
  }
`

/** Fixed, so the bank keeps its shape; the weather only moves the threshold. */
const bankStand = new Float32Array(BANK_MASSES)
const bankTall = new Float32Array(BANK_MASSES)
{
  const groups = BANK_MASSES / 3
  for (let j = 0; j < BANK_MASSES; j++) {
    const g = j / 3
    const gi = Math.floor(g)
    const t = g - gi
    const f = t * t * (3 - 2 * t)
    const a = hash(gi, 13, 5)
    const b = hash((gi + 1) % groups, 13, 5)
    bankStand[j] = (a + (b - a) * f) * 0.6 + hash(j, 92, 7) * 0.4
    bankTall[j] = hash(j, 44, 9)
  }
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1)
  return t * t * (3 - 2 * t)
}

const warmTarget = new Color(palette.lightWarm)
const coolTarget = new Color(palette.shadeCool)
const white = new Color(1, 1, 1)
const scratch = new Color()
const cloudLitBase = new Color(palette.cloudLit)
const cloudShadeBase = new Color(palette.cloudShade)
const alpenTarget = new Color(palette.alpenglow)

function byLuminance(c: Color): Color {
  const l = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
  return c.multiplyScalar(1 / Math.max(l, 1e-4))
}
byLuminance(warmTarget)
byLuminance(coolTarget)

/** Valley fog: top in metres above sea level and strength, at dawn, noon, golden hour and night. */
const VALLEY_FOG = [
  { at: 0, top: 1750, strength: 0.55 },
  { at: 0.4, top: 1150, strength: 0.22 },
  { at: 0.65, top: 1350, strength: 0.32 },
  { at: 1, top: 1600, strength: 0.42 },
]

export function paintedCover(fogFactor: number, dayTime: number): number {
  const clearness = 1 - Math.min(Math.max((fogFactor - 1) / 0.3, 0), 1)
  return 0.22 + 0.78 * Math.min(Math.max((fogFactor - 1) / 0.8, 0), 1) + cumulus(dialToHour(Math.min(dayTime, 1)), false) * clearness
}

export interface LookInputs {
  sun: Vector3
  sunLinear: Color
  sunIntensity: number
  zenithLinear: Color
  horizonLinear: Color
  fogLinear: Color
  night: number
}

/**
 * @param dayTime 0 dawn to 1 night.
 * @param fogFactor 1 clear to 2.8 storm.
 * @param underwater 0 in air to 1 under water.
 * @param elevationOffset World Y plus this is metres above sea level.
 */
export function updateLook(
  light: LookInputs,
  dt: number,
  dayTime: number,
  fogFactor: number,
  underwater: number,
  passOn: boolean,
  width: number,
  height: number,
  elevationOffset: number,
  windX: number,
  windZ: number,
): void {
  const u = lookUniforms
  const night = light.night
  u.uLookSun.value.copy(light.sun)
  const lowSun = (1 - Math.min(Math.max((light.sun.y - 0.25) / 0.45, 0), 1)) * (1 - night)
  u.uLookWarm.value.copy(white).lerp(warmTarget, (0.34 + 0.22 * lowSun) * (1 - night))
  u.uLookCool.value.copy(white).lerp(coolTarget, 0.2 - 0.08 * night + 0.06 * lowSun)
  // A little cool sky fill keeps the green fresh under a warm low sun. More
  // turns every shaded slope and the fog in it a saturated blue.
  u.uLookAmbient.value.copy(white).lerp(coolTarget, (0.08 + 0.1 * lowSun) * (1 - night)).multiplyScalar(1 + 0.3 * lowSun * (1 - night))

  scratch.copy(light.fogLinear).lerp(light.zenithLinear, 0.1 * (1 - 0.6 * night)).convertLinearToSRGB()
  u.uLookHaze.value.copy(scratch)

  let k = 0
  while (k < VALLEY_FOG.length - 2 && dayTime > VALLEY_FOG[k + 1]!.at) k++
  const a = VALLEY_FOG[k]!
  const b = VALLEY_FOG[k + 1]!
  const f = Math.min(Math.max((dayTime - a.at) / (b.at - a.at), 0), 1)
  const air = 1 - underwater
  u.uLookAir.value.set(
    Math.sqrt(fogFactor) / 13000,
    0.55 * air,
    a.top + (b.top - a.top) * f - elevationOffset,
    (a.strength + (b.strength - a.strength) * f) * air,
  )

  const cloud = u.uLookCloud.value
  // A clear afternoon builds cumulus even with the weather pinned, so a pinned
  // time shows that hour's sky.
  const cover = paintedCover(fogFactor, dayTime)
  cloud.x = (cloud.x + windX * CLOUD_SPEED * dt) % CLOUD_TILE
  cloud.y = (cloud.y + windZ * CLOUD_SPEED * dt) % CLOUD_TILE
  cloud.z = cover
  // More and taller masses as the cover grows. Low and wide: a mass taller
  // than it is wide reads as a pale column once the haze flattens it.
  const threshold = 0.52 - 0.14 * smoothstep(0.2, 0.5, cover)
  const bank = u.uLookBank.value
  for (let j = 0; j < BANK_MASSES; j++) {
    const stand = bankStand[j]!
    const tall = bankTall[j]!
    bank[j] = stand < threshold ? -0.3 : (0.55 + 0.5 * tall) * smoothstep(threshold, threshold + 0.15, stand)
  }
  cloud.w = 0.3 * (1 - night) * (1 - Math.min(Math.max((cover - 0.55) / 0.4, 0), 1))

  u.uLookGrade.value.set(passOn ? 0 : 1, 1 - night, 0.2, 0.08)
  u.uLookScreen.value.set(1 / Math.max(width, 1), 1 / Math.max(height, 1))

  // After sunset (dayTime 0.82) only the peaks keep the sun.
  const afterSun = Math.max(0, 1 - Math.abs(dayTime - 0.82) / 0.1) * (1 - night)
  const glow = Math.min(1, lowSun * 0.75 + afterSun * 0.8) * (1 - Math.min(Math.max((cover - 0.5) / 0.3, 0), 1))
  const sunMax = Math.max(light.sunLinear.r, light.sunLinear.g, light.sunLinear.b, 1e-4)
  const alpen = u.uLookAlpen.value
  alpen.setRGB(
    Math.min(Math.max(alpenTarget.r / (light.sunLinear.r / sunMax), 0.5), 1.6),
    Math.min(Math.max(alpenTarget.g / (light.sunLinear.g / sunMax), 0.5), 1.6),
    Math.min(Math.max(alpenTarget.b / (light.sunLinear.b / sunMax), 0.5), 1.6),
  )
  alpen.multiplyScalar(1.25).lerp(white, 1 - glow)
  u.uLookAlpenGlow.value.copy(alpenTarget).multiplyScalar(0.6 * lowSun + 3.2 * afterSun)
  u.uLookAlpenAlt.value.set(2300 - elevationOffset, 3300 - elevationOffset, afterSun * 0.85)

  u.uLookSunColor.value.copy(light.sunLinear).multiplyScalar(light.sunIntensity)
  u.uLookSky.value.set(night, (1 - 0.7 * Math.min(Math.max((cover - 0.4) / 0.5, 0), 1)) * (1 + 1.2 * lowSun), lowSun)
  // Under a full cover the sun does not reach the cloud tops, so they turn to
  // the fog's grey.
  const heavy = Math.min(Math.max((cover - 0.5) / 0.4, 0), 1)
  u.uLookCloudLit.value.copy(cloudLitBase).lerp(light.sunLinear, 0.35).lerp(light.fogLinear, 0.75 * heavy).multiplyScalar(1 - 0.72 * night)
  u.uLookCloudShade.value.copy(cloudShadeBase).lerp(light.horizonLinear, 0.4).lerp(light.fogLinear, 0.5 * Math.min(cover, 1) * (1 - night)).multiplyScalar(1 - 0.62 * night)
  const storm = Math.min(Math.max((fogFactor - 1.8) / 1, 0), 1)
  u.uLookCloudLit.value.multiplyScalar(1 - 0.45 * storm)
  u.uLookCloudShade.value.multiplyScalar(1 - 0.5 * storm)

  scratch.copy(light.fogLinear).lerp(u.uLookCloudLit.value, 0.5 * (1 - night) * (1 - 0.6 * storm)).convertLinearToSRGB()
  u.uLookMist.value.copy(scratch)
}

export function disposeLook(): void {
  noiseTexture?.dispose()
  noiseTexture = null
  villageTexture?.dispose()
  villageTexture = null
  disposeRelief()
  lookUniforms.uLookVillage.value = null
  lookUniforms.uLookVillageMap.value.set(0, 0, 0, 0)
}
