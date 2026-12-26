import {
  BackSide,
  Color,
  DoubleSide,
  DataTexture,
  Mesh,
  MeshBasicMaterial,
  MeshToonMaterial,
  LinearFilter,
  RedFormat,
  SpriteMaterial,
  type Texture,
  UnsignedByteType,
  Vector2,
  Vector4,
  type Material,
  type WebGLProgramParametersWithUniforms,
  type WebGLRenderer,
} from 'three'
import { computeOutlineNormals, OUTLINE_NORMAL } from '../geometry'
import { palette } from '../../engine/palette'
import { TERRAIN_ATTRIBUTE, TERRAIN_ELEVATION_RANGE, TERRAIN_SHADE_RANGE } from '../../engine/terrain/attributes'
import { NIGHT_SKY_FRAGMENT, NIGHT_SKY_PARS } from './night-sky'
import { MASONRY_FRAGMENT, MASONRY_FRAGMENT_PARS, MASONRY_VERTEX, MASONRY_VERTEX_PARS } from './masonry'
import { receiveSunShadow } from './shadow'
import { RELIEF_NORMAL, reliefDefines } from './relief'
import { addLookUniforms, BANK_MASSES, CLOUD_TILE, CLOUD_Y, lookDefines, LOOK_GROUND, LOOK_PARS, LOOK_PATCH, LOOK_TOON_LIGHTS, LOOK_VERTEX, LOOK_VERTEX_PARS, getLookNoise } from './look'

export interface ToonMaterialOptions {
  color?: number | string
  vertexColors?: boolean
  emissive?: number | string
  emissiveIntensity?: number
  noise?: number
  transparent?: boolean
  opacity?: number
  alphaTest?: number
  side?: Material['side']
  name?: string
  /**
   * Needs the `aTerrain` attribute. `userData.snowline` is in metres above sea
   * level; `userData.lakeMap` is the lake map's corner x and z, one over its
   * size in metres, and its texels per side (0 for off).
   */
  terrain?: { snowline: number; snowColor: number | string }
  roofSnow?: boolean
  grassPatch?: boolean
  masonry?: boolean
}

export { TERRAIN_ATTRIBUTE, TERRAIN_ELEVATION_RANGE, TERRAIN_SHADE_RANGE } from '../../engine/terrain/attributes'

const NIGHT_TINT = (() => {
  const c = new Color(palette.skyHorizonNight)
  const luma = 0.3 * c.r + 0.59 * c.g + 0.11 * c.b
  return `vec3(${(c.r / luma).toFixed(3)}, ${(c.g / luma).toFixed(3)}, ${(c.b / luma).toFixed(3)})`
})()
const NIGHT_TINT_STRENGTH = 0.75

/** Marks where a material's own colour is final, before the haze and fog; options add their work there. */
export const BEFORE_FOG = '// bernina: before fog'

const RAMP_WIDTH = 32
const RAMP_SHADE = 0.5
const RAMP_MID = 0.78
/**
 * Where the shadow and middle steps end, in ramp coordinates. The ramp is
 * sampled at `dot(N, L) * 0.5 + 0.5`, so 0.5 is the terminator; ending the
 * shadow step a little past it separates grazing faces from sunlit ones.
 */
const RAMP_BREAK = 0.56
const RAMP_BREAK_MID = 0.7

/** Shared, because a DataTexture per material would cost a texture unit per draw call. */
let gradientMap: DataTexture | null = null

function getGradientMap(): DataTexture {
  if (!gradientMap) {
    const data = new Uint8Array(RAMP_WIDTH)
    for (let i = 0; i < RAMP_WIDTH; i++) {
      const x = (i + 0.5) / RAMP_WIDTH
      data[i] = Math.round((x < RAMP_BREAK ? RAMP_SHADE : x < RAMP_BREAK_MID ? RAMP_MID : 1) * 255)
    }
    gradientMap = new DataTexture(data, RAMP_WIDTH, 1, RedFormat, UnsignedByteType)
    gradientMap.minFilter = LinearFilter
    gradientMap.magFilter = LinearFilter
    gradientMap.generateMipmaps = false
    gradientMap.needsUpdate = true
  }
  return gradientMap
}

/** Grain, so large meadows and snowfields do not band on 8-bit displays. */
const NOISE_CHUNK = /* glsl */ `
  float berninaHash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
`

export function createToonMaterial(options: ToonMaterialOptions = {}): MeshToonMaterial {
  const noise = options.noise ?? 0.04

  const material = new MeshToonMaterial({
    color: new Color(options.color ?? 0xffffff),
    gradientMap: getGradientMap(),
    vertexColors: options.vertexColors ?? false,
    transparent: options.transparent ?? false,
    opacity: options.opacity ?? 1,
    alphaTest: options.alphaTest ?? 0,
    emissive: new Color(options.emissive ?? 0x000000),
    emissiveIntensity: options.emissiveIntensity ?? 1,
  })

  if (options.name) material.name = options.name
  if (options.side !== undefined) material.side = options.side

  const terrain = options.terrain
  const roofSnow = options.roofSnow ?? false
  {
    const night = { value: 0 }
    const wet = { value: 0 }
    const snowAmount = { value: 0 }
    if (roofSnow) material.userData.roofSnow = snowAmount
    const snowline = { value: terrain?.snowline ?? 0 }
    const snowColor = { value: new Color(terrain?.snowColor ?? 0xffffff) }
    const lakeSurface: { value: Texture | null } = { value: null }
    const lakeMap = { value: new Vector4(0, 0, 0, 0) }
    const lakeTint = { value: new Color(palette.waterUnderDeep) }
    const shoreBox = { value: new Vector4(0, 0, 0, 0) }
    if (terrain) {
      material.userData.lakeTint = lakeTint
      material.userData.shoreBox = shoreBox
      material.userData.snowline = snowline
      material.userData.lakeSurface = lakeSurface
      material.userData.lakeMap = lakeMap
      material.userData.night = night
      material.userData.wet = wet
    }
    material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
      addLookUniforms(shader.uniforms)
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${LOOK_VERTEX_PARS}`)
        .replace('#include <project_vertex>', `#include <project_vertex>\n${LOOK_VERTEX}`)
      shader.fragmentShader = lookDefines(shader.outputColorSpace) + shader.fragmentShader
        .replace('#include <common>', `#include <common>\n varying vec3 vLookWorld;\n varying float vLookCumulus;\n${LOOK_PARS}\n #define LOOK_RAMP_SHADE ${RAMP_SHADE.toFixed(3)}`)
        .replace('#include <lights_toon_pars_fragment>', LOOK_TOON_LIGHTS)
        .replace('#include <lights_fragment_begin>', `lookCumulus = vLookCumulus;\nlookCloudLight = lookCloudShadow(vLookWorld);\n#include <lights_fragment_begin>`)
        .replace(
          '#include <fog_fragment>',
          `${BEFORE_FOG}
           #ifdef USE_FOG
             gl_FragColor.rgb = lookAir(gl_FragColor.rgb, vLookWorld, vFogDepth, fogColor, fogDensity);
           #endif
           gl_FragColor.rgb = lookFinish(gl_FragColor.rgb);`,
        )
      if (options.masonry) {
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', `#include <common>\n${MASONRY_VERTEX_PARS}`)
          .replace('#include <begin_vertex>', `#include <begin_vertex>\n${MASONRY_VERTEX}`)
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `#include <common>\n${MASONRY_FRAGMENT_PARS}`)
          .replace('#include <color_fragment>', `#include <color_fragment>\n${MASONRY_FRAGMENT}`)
      }
      if (options.grassPatch) shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>\n${LOOK_PATCH}`)
      if (roofSnow) {
        shader.uniforms.uRoofSnow = snowAmount
        shader.uniforms.uRoofSnowColor = { value: new Color(palette.snow) }
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', `#include <common>\n varying vec2 vRoofUp;`)
          .replace(
            '#include <begin_vertex>',
            `#include <begin_vertex>
             #ifdef USE_INSTANCING
               mat4 roofModel = modelMatrix * instanceMatrix;
             #else
               mat4 roofModel = modelMatrix;
             #endif
             // Instances scale unevenly (a roof is wide and low), so the normal
             // takes the inverse scale: the plain matrix would tilt every slope
             // toward vertical and no roof would count as upward.
             mat3 roofBasis = mat3(roofModel);
             vec3 roofScale2 = vec3(dot(roofBasis[0], roofBasis[0]), dot(roofBasis[1], roofBasis[1]), dot(roofBasis[2], roofBasis[2]));
             vec3 roofNormal = normalize(roofBasis * (objectNormal / roofScale2));
             vec3 roofWorld = (roofModel * vec4(transformed, 1.0)).xyz;
             vRoofUp = vec2(roofNormal.y, dot(roofNormal, cameraPosition - roofWorld));`,
          )
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `#include <common>\n uniform float uRoofSnow;\n uniform vec3 uRoofSnowColor;\n varying vec2 vRoofUp;`)
          .replace(
            '#include <color_fragment>',
            `#include <color_fragment>
             if (vRoofUp.y > 0.0) diffuseColor.rgb = mix(diffuseColor.rgb, uRoofSnowColor, uRoofSnow * smoothstep(0.3, 0.6, vRoofUp.x));`,
          )
      }
      if (noise > 0) {
        shader.uniforms.uNoiseStrength = { value: noise }
        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            `#include <common>\n uniform float uNoiseStrength;\n${NOISE_CHUNK}`,
          )
          .replace(
            '#include <dithering_fragment>',
            // Not into the finishing pass's linear target: its sRGB encode
            // multiplies a grain near black by up to 13.
            `#include <dithering_fragment>
             #ifndef LOOK_LINEAR_OUT
               float berninaGrain = berninaHash(gl_FragCoord.xy) - 0.5;
               gl_FragColor.rgb = max(gl_FragColor.rgb + berninaGrain * uNoiseStrength, 0.0);
             #endif`,
          )
      }
      if (terrain) {
        shader.uniforms.uSnowline = snowline
        shader.uniforms.uSnowColor = snowColor
        shader.uniforms.uLakeSurface = lakeSurface
        shader.uniforms.uLakeMap = lakeMap
        shader.uniforms.uLakeTint = lakeTint
        shader.uniforms.uShoreBox = shoreBox
        shader.uniforms.uNight = night
        shader.uniforms.uWet = wet
        shader.uniforms.uLakeFoam = { value: new Color(palette.waterFoam) }
        shader.uniforms.uLakeMud = { value: new Color(palette.lakeMud) }
        shader.uniforms.uLakeAlgae = { value: new Color(palette.lakeAlgae) }
        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            `#include <common>
             attribute vec4 ${TERRAIN_ATTRIBUTE};
             varying vec4 vTerrain;
             varying vec3 vLakeWorld;
             uniform sampler2D uLookVillage;
             uniform vec4 uLookVillageMap;
             varying float vLookVillage;`,
          )
          .replace(
            '#include <begin_vertex>',
            `#include <begin_vertex>
             vTerrain = ${TERRAIN_ATTRIBUTE};
             vLakeWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
             vLookVillage = uLookVillageMap.z > 0.5 ? textureLod(uLookVillage, (vLakeWorld.xz - uLookVillageMap.xx) * uLookVillageMap.y, 0.0).r : 0.0;`,
          )
        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            `#include <common>
             uniform float uSnowline;
             uniform vec3 uSnowColor;
             uniform sampler2D uLakeSurface;
             uniform vec4 uLakeMap;
             uniform vec3 uLakeTint;
             uniform vec4 uShoreBox;
             uniform float uNight;
             uniform float uWet;
             uniform vec3 uLakeFoam;
             uniform vec3 uLakeMud;
             uniform vec3 uLakeAlgae;
             varying vec4 vTerrain;
             varying vec3 vLakeWorld;
             varying float vLookVillage;
             ${noise > 0 ? '' : NOISE_CHUNK}`,
          )
          .replace(
            '#include <color_fragment>',
            `#include <color_fragment>
             ${LOOK_GROUND}
             // Elevation and the snow flag are per vertex, so across a facet
             // they interpolate; the narrow smoothsteps turn that back into a
             // crisp edge that cuts through facets instead of along their sides.
             float berninaSnow = smoothstep(uSnowline - 6.0, uSnowline + 6.0, vTerrain.z * ${TERRAIN_ELEVATION_RANGE.toFixed(1)} + lookSnowLift)
               * smoothstep(0.35, 0.65, vTerrain.y);
             berninaSnow = max(berninaSnow, lookDrift * smoothstep(0.35, 0.65, vTerrain.y));
             {
               vec3 aC = diffuseColor.rgb;
               float aIce = smoothstep(0.55, 0.7, min(aC.r, min(aC.g, aC.b)));
               float aGrey = 1.0 - clamp((aC.g - max(aC.r, aC.b)) / 0.1, 0.0, 1.0);
               float aRock = aGrey * smoothstep(0.15, 0.3, dot(aC, vec3(0.2126, 0.7152, 0.0722)));
               lookSnow = max(max(berninaSnow, aIce), 0.5 * aRock);
             }
             diffuseColor.rgb = mix(diffuseColor.rgb, uSnowColor, berninaSnow) * vTerrain.x * ${TERRAIN_SHADE_RANGE.toFixed(1)};
             if (uLakeMap.w > 0.5) {
               vec2 berninaUv = (vLakeWorld.xz - uLakeMap.xy) * uLakeMap.z;
               float berninaLake = texture2D(uLakeSurface, berninaUv).r;
               float berninaUnder = berninaLake - vLakeWorld.y;
               // Taken before the branch: derivatives are undefined inside one.
               float berninaPx = max(fwidth(berninaUnder), 1e-4);
               float berninaShore = -1000.0;
               if (berninaUnder > -1.5) {
                 // The shore distance is filtered here by hand because float
                 // textures are not filterable everywhere.
                 vec2 berninaT = berninaUv * uLakeMap.w - 0.5;
                 vec2 berninaF = fract(berninaT);
                 vec2 berninaBase = (floor(berninaT) + 0.5) / uLakeMap.w;
                 float berninaStep = 1.0 / uLakeMap.w;
                 float berninaD00 = textureLod(uLakeSurface, berninaBase, 0.0).g;
                 float berninaD10 = textureLod(uLakeSurface, berninaBase + vec2(berninaStep, 0.0), 0.0).g;
                 float berninaD01 = textureLod(uLakeSurface, berninaBase + vec2(0.0, berninaStep), 0.0).g;
                 float berninaD11 = textureLod(uLakeSurface, berninaBase + vec2(berninaStep), 0.0).g;
                 berninaShore = mix(mix(berninaD00, berninaD10, berninaF.x), mix(berninaD01, berninaD11, berninaF.x), berninaF.y);
               }
               float berninaOn = smoothstep(-45.0, -30.0, berninaShore);
               float berninaDamp = (1.0 - smoothstep(0.05, 0.55, -berninaUnder)) * berninaOn;
               float berninaGrey = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
               vec3 berninaDampColor = mix(diffuseColor.rgb, vec3(berninaGrey), 0.3) * 0.84;
               diffuseColor.rgb = mix(diffuseColor.rgb, berninaDampColor, berninaDamp);
               // Inside the lake only. The noise is read at its base level: past the
               // distance that would alias, the bed is under the water's opaque surface.
               if (berninaShore > 1.0) {
                 // Ground that reaches the surface inside the lake is a mud bank: soft brown with a
                 // green film of algae, wet and dark, and no foam round it.
                 float berninaInside = smoothstep(1.0, 3.0, berninaShore);
                 float berninaBank = berninaInside * (1.0 - smoothstep(0.2, 1.4, -berninaUnder)) * (1.0 - smoothstep(0.6, 2.5, berninaUnder));
                 float berninaFilm = smoothstep(0.35, 0.7, berninaHash(floor(vLakeWorld.xz / 2.3)) * 0.4 + textureLod(uLookNoise, vLakeWorld.xz / 23.0, 0.0).g * 0.6);
                 vec3 berninaMud = mix(uLakeMud, uLakeAlgae, berninaFilm * 0.7) * vTerrain.x * ${TERRAIN_SHADE_RANGE.toFixed(1)};
                 diffuseColor.rgb = mix(diffuseColor.rgb, berninaMud, berninaBank * 0.85);
                 // The lake bed: mud, algae or glacial silt, with the rock of steep faces left showing.
                 float berninaFloor = berninaInside * smoothstep(0.6, 2.0, berninaUnder);
                 if (berninaFloor > 0.0) {
                   float berninaRocky = smoothstep(0.1, 0.3, dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)))
                     * (1.0 - clamp((diffuseColor.g - max(diffuseColor.r, diffuseColor.b)) / 0.1, 0.0, 1.0));
                   float berninaPatch = smoothstep(0.4, 0.7, textureLod(uLookNoise, vLakeWorld.xz / 37.0, 0.0).r * 0.7 + textureLod(uLookNoise, vLakeWorld.xz / 9.0, 0.0).b * 0.3);
                   vec3 berninaBed = mix(uLakeMud, uLakeAlgae, berninaPatch) * vTerrain.x * ${TERRAIN_SHADE_RANGE.toFixed(1)};
                   diffuseColor.rgb = mix(diffuseColor.rgb, berninaBed, berninaFloor * (1.0 - 0.6 * berninaRocky));
                 }
               }
             }
             diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * diffuseColor.rgb * 1.6, 0.35 * uWet) * (1.0 - 0.2 * uWet);
             float berninaLuma = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
             diffuseColor.rgb = mix(diffuseColor.rgb, berninaLuma * ${NIGHT_TINT}, uNight * ${NIGHT_TINT_STRENGTH.toFixed(2)});`,
          )
        shader.fragmentShader = reliefDefines() + shader.fragmentShader.replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>\n${RELIEF_NORMAL}`,
        )
      }
      if (shader.shadowMapEnabled) receiveSunShadow(shader)
    }
    // Materials that differ only by onBeforeCompile must not share a program.
    material.customProgramCacheKey = () =>
      `bernina-toon-look-${options.grassPatch ? 'patch' : ''}-${noise}-${terrain ? 'terrain' : ''}-${roofSnow ? 'roofsnow' : ''}-${options.masonry ? 'masonry' : ''}`
  }

  return material
}

export interface OutlineOptions {
  color?: number | string
  thickness?: number
  name?: string
  /** For scaled instances: the push is divided by each instance's scale, so every building gets the same line weight. */
  instanced?: boolean
  /**
   * A car whose interior shows through its glass: within `range` metres of
   * the camera the hull is left out between heights `y0` and `y1` along the
   * sides, where it would stand behind the far windows. `half` is the car's
   * half length; its ends keep their outline.
   */
  cutaway?: { range: { value: number }; y0: number; y1: number; half: number }
}

export const DEFAULT_OUTLINE_THICKNESS = 0.03

/**
 * The back-face material of an inverted-hull outline. The hull is pushed
 * along `aOutlineNormal` rather than scaled, because a scale grows with the
 * distance from the model's origin and the line reads uneven.
 */
export function createOutlineMaterial(options: OutlineOptions = {}): MeshBasicMaterial {
  const thickness = options.thickness ?? DEFAULT_OUTLINE_THICKNESS
  const instanced = options.instanced === true
  const material = new MeshBasicMaterial({
    color: new Color(options.color ?? 0x2b2b2b),
    side: BackSide,
  })
  if (options.name) material.name = options.name

  const cut = options.cutaway
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uOutlineThickness = { value: thickness }
    if (cut) shader.uniforms.uCutRange = cut.range
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         attribute vec3 ${OUTLINE_NORMAL};
         uniform float uOutlineThickness;
         ${cut ? 'varying vec3 vOutlineLocal;\n varying float vOutlineDistance;' : ''}`,
      )
      .replace('#include <project_vertex>', `#include <project_vertex>\n ${cut ? 'vOutlineDistance = length(mvPosition.xyz);' : ''}`)
      .replace(
        '#include <begin_vertex>',
        instanced
          ? `#include <begin_vertex>
             vec3 berninaScale = vec3(
               length(instanceMatrix[0].xyz),
               length(instanceMatrix[1].xyz),
               length(instanceMatrix[2].xyz));
             transformed += ${OUTLINE_NORMAL} * uOutlineThickness / max(berninaScale, vec3(1e-3));
             ${cut ? 'vOutlineLocal = transformed;' : ''}`
          : `#include <begin_vertex>
             transformed += ${OUTLINE_NORMAL} * uOutlineThickness;
             ${cut ? 'vOutlineLocal = transformed;' : ''}`,
      )
    if (cut) {
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n varying vec3 vOutlineLocal;\n varying float vOutlineDistance;\n uniform float uCutRange;`)
        .replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>
           if (vOutlineDistance < uCutRange && vOutlineLocal.y > ${cut.y0.toFixed(3)} && vOutlineLocal.y < ${cut.y1.toFixed(3)} && abs(vOutlineLocal.z) < ${(cut.half - 0.4).toFixed(3)}) discard;`,
        )
    }
  }
  material.customProgramCacheKey = () => `bernina-outline-${thickness}-${instanced}${cut ? `-cut-${cut.y0}-${cut.y1}-${cut.half}` : ''}`
  return material
}

export function addOutline(mesh: Mesh, thickness = DEFAULT_OUTLINE_THICKNESS): Mesh {
  computeOutlineNormals(mesh.geometry)
  const outline = new Mesh(
    mesh.geometry,
    createOutlineMaterial({ thickness, name: `${mesh.name || 'mesh'}-outline` }),
  )
  outline.name = `${mesh.name || 'mesh'}-outline`
  // The hull shares the mesh's geometry, so it must not own its disposal.
  outline.userData.sharesGeometry = true
  mesh.add(outline)
  return outline
}

export interface SkyMaterialOptions {
  name?: string
}

/**
 * The sky dome's own uniforms. `uSkyCirrus`: x, 0 to 1, how much of the sky
 * carries cirrus wisps; y, 0 to 1, how many long streaks join them.
 */
export const skyUniforms = {
  uSkyCirrus: { value: new Vector2(0, 0) },
}

export function createSkyMaterial(options: SkyMaterialOptions = {}): MeshBasicMaterial {
  const material = new MeshBasicMaterial({
    vertexColors: true,
    side: BackSide,
    fog: false,
    depthWrite: false,
  })
  if (options.name) material.name = options.name
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    addLookUniforms(shader.uniforms)
    Object.assign(shader.uniforms, skyUniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n varying vec3 vSkyDir;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n vSkyDir = position;`)
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         varying vec3 vSkyDir;
         uniform vec3 uLookSunColor;
         uniform vec3 uLookCloudLit;
         uniform vec3 uLookCloudShade;
         uniform vec3 uLookSky;
         uniform float uLookCloudDetail;
         uniform vec2 uSkyCirrus;
         uniform float uLookBank[${BANK_MASSES}];
         float skyOpen = 1.0;
         ${LOOK_PARS}
         ${NIGHT_SKY_PARS}
         ${SKY_CLOUD_PARS}`,
      )
      .replace('#include <opaque_fragment>', `${SKY_FRAGMENT}\n#include <opaque_fragment>`)
      // Into the finishing pass's target, alpha 0 marks open sky for the light shafts.
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
         gl_FragColor.rgb = lookFinish(gl_FragColor.rgb);
         gl_FragColor.a = uLookGrade.x > 0.5 ? 1.0 : 1.0 - skyOpen * smoothstep(-0.01, 0.03, normalize(vSkyDir).y);`,
      )
  }
  material.customProgramCacheKey = () => 'bernina-sky'
  return material
}

const SKY_CLOUD_PARS = /* glsl */ `
  vec3 skyCloudTone(vec3 n, float thin, float up, float mu, vec3 sunCol, float night) {
    float ndl = dot(n, uLookSun);
    float light = smoothstep(-0.6, 0.9, ndl) * mix(0.5, 1.0, up);
    vec3 under = uLookCloudShade * vec3(0.78, 0.86, 1.0) * 0.85;
    vec3 c = mix(under, uLookCloudLit * 0.92, light);
    c += sunCol * thin * (0.2 * smoothstep(0.0, 0.6, ndl) + 0.7 * pow(max(mu, 0.0), 5.0) + 0.6 * uLookSky.z * pow(max(mu, 0.0), 2.0)) * (1.0 - night);
    return c;
  }

  // Masses are two cells wide, so no side is steeper than about 60 degrees.
  float skyBankHeight(float u) {
    float x = u * 0.5;
    float i = floor(x);
    return mix(uLookBank[int(mod(i, ${BANK_MASSES}.0))], uLookBank[int(mod(i + 1.0, ${BANK_MASSES}.0))], smoothstep(0.0, 1.0, x - i));
  }

  // Drawn in angle, since at 30 km and more it would barely move as the camera flies.
  vec4 skyCloudBank(vec3 d, float mu, vec3 sunCol, float night, vec3 skyBehind) {
    // 48 cells round the horizon, a cell about 7.5 degrees; v in the same units.
    float u = atan(d.z, d.x) / 6.2831853 * 48.0 + uLookCloud.x / 2400.0;
    // asin by its series: within 0.2 percent up to the bank's 25 degrees.
    float v = d.y * (1.0 + d.y * d.y / 6.0) / 6.2831853 * 48.0;
    if (v > 3.4 || v < 0.1) return vec4(0.0);
    float mi = floor(u * 0.5);
    float reach = -1.0;
    for (int k = -1; k <= 2; k++) reach = max(reach, uLookBank[int(mod(mi + float(k), ${BANK_MASSES}.0))]);
    if (v > reach + 0.75) return vec4(0.0);
    const float K = 0.07;
    float body = skyBankHeight(u);
    float bodySlope = (skyBankHeight(u + 0.05) - body) / 0.05;
    float sum = exp((body - 0.35 - v) / K);
    vec2 grad = sum * vec2(bodySlope, -1.0);
    // Unequal lobes, because a row of equal small puffs reads as a comb.
    int octaves = uLookCloudDetail > 0.5 ? 2 : 1;
    for (int o = 0; o < octaves; o++) {
      float size = o == 0 ? 0.8 : 1.2;
      for (int m = -1; m <= 1; m++) {
        float k = floor(u / size) + float(m);
        float seed = mod(k, 48.0 / size) + float(o) * 61.0;
        // Each lobe stays well inside the three cells looked at, or the
        // smooth maximum would step where a lobe drops out of the loop.
        float cx = (k + 0.3 + 0.4 * lookHash(vec2(seed, 3.1))) * size;
        float r = size * (0.65 + 0.25 * lookHash(vec2(seed, 5.7)));
        float top = skyBankHeight(cx);
        if (top < 0.0) continue;
        vec2 q = vec2(u - cx, v - (top - (0.35 + 0.5 * lookHash(vec2(seed, 8.3))) * r));
        float lq = max(length(q), 1e-4);
        float w = exp((r - lq) / K);
        sum += w;
        grad -= w * q / lq;
      }
    }
    float inside = K * log(max(sum, 1e-30));
    grad /= max(sum, 1e-30);
    float base = 0.45;
    if (v - base < inside) {
      inside = v - base;
      grad = vec2(0.0, 1.0);
    }
    float px = max(fwidth(v), 1e-4);
    float cover = smoothstep(-px, 3.0 * px + 0.02, inside) * mix(0.7, 1.0, smoothstep(0.0, 0.25, inside));
    if (cover <= 0.0) return vec4(0.0);
    vec2 outward = -grad / max(length(grad), 1e-6);
    float thin = 1.0 - smoothstep(0.0, 0.6, inside);
    vec2 n2 = outward * thin * 0.95;
    vec3 right = normalize(vec3(-d.z, 0.0, d.x) + 1e-5);
    vec3 n = normalize(right * n2.x + vec3(0.0, 1.0, 0.0) * n2.y - d * sqrt(1.0 - dot(n2, n2)));
    vec3 c = skyCloudTone(n, thin * thin, smoothstep(base, base + 1.8, v), mu, sunCol, night);
    c = mix(c, skyBehind, 0.3 + 0.35 * (1.0 - smoothstep(base, base + 1.2, v)));
    return vec4(c, cover);
  }
`

const SKY_FRAGMENT = /* glsl */ `
  {
    vec3 d = normalize(vSkyDir);
    float mu = dot(d, uLookSun);
    float night = uLookSky.x;
    vec3 sunCol = uLookSunColor;
    vec2 sunXZ = normalize(uLookSun.xz + 1e-4);
    // At night the light follows the fixed moonlight, not the drawn moon, so the glow fades out.
    float sunUp = 1.0 - smoothstep(0.5, 0.85, night);
    float glow = pow(max(mu, 0.0), 5.0) * 0.22 + pow(max(mu, 0.0), 48.0) * 0.45;
    outgoingLight += sunCol * glow * uLookSky.y * sunUp * smoothstep(-0.05, 0.05, d.y);
    float band = pow(1.0 - clamp(d.y, 0.0, 1.0), 6.0) * max(dot(normalize(d.xz + 1e-4), sunXZ), 0.0);
    outgoingLight += sunCol * band * 0.35 * uLookSky.z;
    float disc = smoothstep(mix(0.99955, 0.99985, night), mix(0.99972, 0.99992, night), mu);
    outgoingLight = mix(outgoingLight, sunCol * 2.2 + 0.6, disc * uLookSky.y * sunUp);
    vec3 skyBehind = outgoingLight;
    ${NIGHT_SKY_FRAGMENT}
    float bankShown = smoothstep(0.52, 0.62, uLookCloud.z) * (1.0 - smoothstep(0.7, 0.9, uLookCloud.z));
    if (bankShown > 0.0) {
      vec4 bank = skyCloudBank(d, mu, sunCol, night, skyBehind);
      outgoingLight = mix(outgoingLight, bank.rgb, bank.a * bankShown);
      skyOpen *= 1.0 - bank.a * bankShown;
    }
    float lid = smoothstep(0.55, 0.8, uLookCloud.z);
    if (d.y > 0.02 && lid > 0.0) {
      // Toward the horizon the field is scaled about the camera, so the plane
      // does not pack the clouds into flakes.
      vec2 p = cameraPosition.xz + d.xz * ((${CLOUD_Y.toFixed(1)} - cameraPosition.y) / max(d.y, 0.03));
      float far = 1.0 - smoothstep(0.05, 0.45, d.y);
      p = cameraPosition.xz + (p - cameraPosition.xz) * mix(0.8, 0.45, far);
      vec2 uv = (p + uLookCloud.xy) / ${CLOUD_TILE.toFixed(1)};
      vec4 a = texture2D(uLookNoise, uv);
      vec4 b = texture2D(uLookNoise, mat2(0.8, -0.6, 0.6, 0.8) * uv * 1.7 + 0.37);
      float v = a.r * 0.5 + a.g * 0.3 + b.b * 0.2;
      float th = mix(0.68, 0.34, uLookCloud.z) + 0.05 * far;
      float px = max(fwidth(v), 0.002);
      float c = smoothstep(th - px, th + 3.0 * px + 0.015, v) * mix(0.75, 1.0, smoothstep(th, th + 0.05, v));
      c *= smoothstep(0.1, 0.28, d.y);
      if (c > 0.0) {
        float deep = smoothstep(th, th + 0.18, v);
        vec2 slope = vec2(0.0);
        if (uLookCloudDetail > 0.5) {
          float e = 350.0 / ${CLOUD_TILE.toFixed(1)};
          vec2 ax = texture2D(uLookNoise, uv + vec2(e, 0.0)).rg;
          vec2 az = texture2D(uLookNoise, uv + vec2(0.0, e)).rg;
          float vx = ax.x * 0.5 + ax.y * 0.3 + b.b * 0.2;
          float vz = az.x * 0.5 + az.y * 0.3 + b.b * 0.2;
          slope = vec2(v - vx, v - vz) * 10.0;
        }
        vec3 n = normalize(vec3(slope.x, 0.5 - 1.0 * deep, slope.y));
        vec3 cloud = skyCloudTone(n, 1.0 - smoothstep(0.0, 0.5, deep), 1.0 - deep, mu, sunCol, night);
        cloud = mix(cloud, skyBehind, 0.15 + 0.3 * far);
        outgoingLight = mix(outgoingLight, cloud, c * 0.96 * lid);
        skyOpen *= 1.0 - c * 0.96 * lid;
      }
    }
    // Cirrus on a true plane, so overhead they lie flat instead of fanning out from the zenith.
    float cirrus = uLookCloudDetail * (1.0 - smoothstep(0.35, 0.7, uLookCloud.z)) * smoothstep(0.04, 0.2, d.y);
    if (cirrus > 0.0 && uSkyCirrus.x + uSkyCirrus.y > 0.0) {
      vec2 p = cameraPosition.xz + d.xz * (6000.0 / max(d.y, 0.05)) + uLookCloud.xy * 2.0;
      vec2 q = vec2(dot(p, vec2(0.8, -0.6)), dot(p, vec2(0.6, 0.8)));
      vec4 bend = texture2D(uLookNoise, q / 90000.0 + 0.21);
      q.y += (bend.r - 0.5) * 9000.0 + (bend.g - 0.5) * 2500.0;
      float wisp = texture2D(uLookNoise, q / vec2(52000.0, 9000.0)).b * 0.65 + texture2D(uLookNoise, q / vec2(21000.0, 4200.0) + 0.43).a * 0.35;
      float field = texture2D(uLookNoise, p / 80000.0 + 0.7).r;
      float amount = uSkyCirrus.x;
      float m = smoothstep(0.52, 0.8, wisp) * smoothstep(mix(0.84, 0.4, amount), mix(0.96, 0.62, amount), field) * step(0.001, amount);
      float streak = texture2D(uLookNoise, q / vec2(160000.0, 12000.0) + 0.61).g;
      float lane = texture2D(uLookNoise, p / 110000.0 + 0.13).g;
      float streaks = uSkyCirrus.y;
      m = max(m, smoothstep(0.62, 0.84, streak) * smoothstep(0.8 - 0.2 * streaks, 0.92 - 0.12 * streaks, lane) * step(0.001, streaks));
      m *= cirrus;
      vec3 cc = uLookCloudLit * 1.05 + sunCol * (0.08 + 0.35 * uLookSky.z + 0.5 * pow(max(mu, 0.0), 4.0)) * (1.0 - night);
      outgoingLight = mix(outgoingLight, cc, m * 0.32);
      skyOpen *= 1.0 - 0.4 * m;
    }
    if (uLookAir.w > 0.001 && cameraPosition.y < uLookAir.z + 80.0) {
      float inMist = lookMist(cameraPosition + d * 8000.0, 8000.0);
      outgoingLight = mix(outgoingLight, sRGBTransferEOTF(vec4(uLookMist, 1.0)).rgb, inMist);
      skyOpen *= 1.0 - inMist;
    }
  }
`

export const BAYER_CHUNK = /* glsl */ `
  float berninaBayer(vec2 p) {
    ivec2 q = ivec2(mod(p, 4.0));
    int i = q.x + q.y * 4;
    int m[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
    return (float(m[i]) + 0.5) / 16.0;
  }
`

/** Opaque: the edge is cut with `alphaTest`, and `userData.fade.value`, 0 to 1, is a dithered fade. */
export function createLabelMaterial(map: Texture): SpriteMaterial {
  const fade = { value: 1 }
  const material = new SpriteMaterial({ map, transparent: false, alphaTest: 0.5, fog: false })
  material.userData.fade = fade
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uFade = fade
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n uniform float uFade;\n${BAYER_CHUNK}`)
      .replace(
        '#include <alphatest_fragment>',
        `#include <alphatest_fragment>
         if (uFade < berninaBayer(gl_FragCoord.xy)) discard;`,
      )
  }
  material.customProgramCacheKey = () => 'bernina-label'
  return material
}

export interface BlobShadowOptions {
  color?: number | string
  strength?: number
  name?: string
}

/**
 * Unit quad, x and z from -0.5 to 0.5. Blended, not dithered: a screen-fixed
 * dither pattern crawls over a moving shadow. Lakes still cover it because
 * they write depth and draw first.
 */
export function createBlobShadowMaterial(options: BlobShadowOptions = {}): MeshBasicMaterial {
  const strength = options.strength ?? 0.6
  const material = new MeshBasicMaterial({ color: new Color(options.color ?? 0x2b2b2b), transparent: true, depthWrite: false })
  if (options.name) material.name = options.name
  // Keeps the quad in front of the surface it lies on even far away, where
  // a few centimetres are under one step of the depth buffer.
  material.polygonOffset = true
  material.polygonOffsetFactor = -2
  material.polygonOffsetUnits = -2
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uBlobStrength = { value: strength }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n varying vec2 vBlob;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n vBlob = position.xz * 2.0;`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n uniform float uBlobStrength;\n varying vec2 vBlob;`)
      .replace(
        '#include <alphatest_fragment>',
        `#include <alphatest_fragment>
         vec2 berninaEdge = abs(vBlob);
         diffuseColor.a = uBlobStrength
           * (1.0 - smoothstep(0.35, 1.0, berninaEdge.x))
           * (1.0 - smoothstep(0.8, 1.0, berninaEdge.y));`,
      )
      .replace(
        '#include <fog_fragment>',
        `#include <fog_fragment>
         #ifdef USE_FOG
           gl_FragColor.a *= 1.0 - fogFactor;
         #endif`,
      )
  }
  material.customProgramCacheKey = () => `bernina-blob-${strength}`
  return material
}

export const WIRE_TANGENT = 'aWireTangent'
export const WIRE_SIDE = 'aWireSide'

export interface WireOptions {
  color?: number | string
  radius?: number
  fadeStart?: number
  fadeEnd?: number
  name?: string
}

/**
 * Ribbons that face the camera, never narrower than a pixel, since a 12 mm
 * wire would otherwise crawl. `userData.pixel.value` is the width of a pixel
 * one metre from the camera, in metres. The mesh must sit at the world
 * origin with no rotation or scale.
 */
export function createWireMaterial(options: WireOptions = {}): MeshBasicMaterial {
  const radius = options.radius ?? 0.006
  const fadeStart = options.fadeStart ?? 300
  const fadeEnd = options.fadeEnd ?? 420
  const pixel = { value: 0.001 }
  const material = new MeshBasicMaterial({ color: new Color(options.color ?? 0x3a3a3a), side: DoubleSide })
  if (options.name) material.name = options.name
  material.userData.pixel = pixel
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uWirePixel = pixel
    addLookUniforms(shader.uniforms)
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         attribute vec3 ${WIRE_TANGENT};
         attribute float ${WIRE_SIDE};
         uniform float uWirePixel;
         varying float vWireFade;
         varying vec3 vWireWorld;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
         vec3 berninaToCamera = cameraPosition - transformed;
         float berninaDistance = length(berninaToCamera);
         vec3 berninaAcross = cross(${WIRE_TANGENT}, berninaToCamera);
         float berninaAcrossLength = length(berninaAcross);
         berninaAcross = berninaAcrossLength > 1e-5 ? berninaAcross / berninaAcrossLength : vec3(0.0, 1.0, 0.0);
         float berninaHalf = max(${radius.toFixed(4)}, berninaDistance * uWirePixel * 0.5);
         if (berninaDistance > ${fadeEnd.toFixed(1)}) berninaHalf = 0.0;
         transformed += berninaAcross * ${WIRE_SIDE} * berninaHalf;
         vWireFade = 1.0 - smoothstep(${fadeStart.toFixed(1)}, ${fadeEnd.toFixed(1)}, berninaDistance);
         vWireWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      )
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n varying float vWireFade;\n varying vec3 vWireWorld;\n${LOOK_PARS}\n${BAYER_CHUNK}`)
      .replace(
        '#include <alphatest_fragment>',
        `#include <alphatest_fragment>
         // A wire is thinner than a pixel's worth of fog: in valley fog it
         // dissolves with the distance it lies inside the fog, where a dark
         // line would cut across the white.
         float berninaMist = lookMist(vWireWorld, length(vWireWorld - cameraPosition));
         if (vWireFade * (1.0 - berninaMist) < berninaBayer(gl_FragCoord.xy)) discard;`,
      )
  }
  material.customProgramCacheKey = () => `bernina-wire-${radius}-${fadeStart}-${fadeEnd}`
  return material
}

export function warmMaterials(renderer: WebGLRenderer): void {
  renderer.initTexture(getGradientMap())
  renderer.initTexture(getLookNoise())
}

export function disposeSharedMaterials(): void {
  gradientMap?.dispose()
  gradientMap = null
}

export { aimShafts, createFinishMaterial } from './finish'
export { lookUniforms, updateLook, disposeLook } from './look'
export { createWaterUniforms, type WaterUniforms } from './water'
