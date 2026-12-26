/** `ROCK_GROUND` runs inside `LOOK_GROUND` and writes `lookDrift`, which the terrain folds into its snow. */
import { Color } from 'three'
import { palette } from '../../engine/palette'
import { TERRAIN_ELEVATION_RANGE } from '../../engine/terrain/attributes'
import { toWorld } from '../../engine/geo'

function vec3Of(hex: number): string {
  const c = new Color(hex)
  return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`
}

/** World Y plus this is metres above sea level. */
const ELEVATION_OFFSET = 400

/** The dry basin of Lago Bianco, Lej Nair and Lej Pitschen, from the dam to north of Lej Pitschen. */
const BASIN_SOUTH = toWorld(46.3925, 10.0365)
const BASIN_NORTH = toWorld(46.4275, 10.0258)
const BASIN_HALF_WIDTH = 1600
/** Metres past each end of the valley line. */
const BASIN_END_MARGIN = 500
/** Dry ground starts about this high, metres above sea level: a little under Lago Bianco (2234 m). */
const BASIN_FLOOR = 2185

function basinGlsl(): string {
  const cx = (BASIN_SOUTH.x + BASIN_NORTH.x) / 2
  const cz = (BASIN_SOUTH.z + BASIN_NORTH.z) / 2
  const dx = BASIN_NORTH.x - BASIN_SOUTH.x
  const dz = BASIN_NORTH.z - BASIN_SOUTH.z
  const length = Math.hypot(dx, dz)
  const ax = dx / length
  const az = dz / length
  const half = length / 2 + BASIN_END_MARGIN
  return /* glsl */ `
  float rockBasin(vec3 w) {
    vec2 q = w.xz - vec2(${cx.toFixed(1)}, ${cz.toFixed(1)});
    vec2 e = vec2(dot(q, vec2(${ax.toFixed(4)}, ${az.toFixed(4)})) / ${half.toFixed(1)}, dot(q, vec2(${(-az).toFixed(4)}, ${ax.toFixed(4)})) / ${BASIN_HALF_WIDTH.toFixed(1)});
    if (dot(e, e) > 1.7) return 0.0;
    // Level 0: 37 m texels never need a coarser one, and a branch leaves no derivatives.
    vec4 n = textureLod(uLookNoise, w.xz / 2400.0 + 0.37, 0.0);
    float inside = 1.0 - smoothstep(0.72, 1.12, length(e) + (n.g - 0.5) * 0.45);
    float band = smoothstep(${(BASIN_FLOOR - 40).toFixed(1)}, ${(BASIN_FLOOR + 40).toFixed(1)}, w.y + ${ELEVATION_OFFSET.toFixed(1)} + (n.b - 0.5) * 120.0);
    return inside * band;
  }
`
}

export const ROCK_PARS = /* glsl */ `
  const vec3 ROCK_GRANITE = ${vec3Of(palette.granite)};
  // The basin grass over its luminance: olive green, which mixes with the gold of the dry patches.
  const vec3 ROCK_BASIN_TINT = vec3(0.86, 1.14, 0.56);
${basinGlsl()}
`

export const ROCK_GROUND = /* glsl */ `
  {
    vec3 rBase = diffuseColor.rgb;
    float rElev = vLookWorld.y + ${ELEVATION_OFFSET.toFixed(1)};
    // Glacier is pale and blue; snow is not painted yet at this point.
    float rIce = smoothstep(0.5, 0.62, min(rBase.r, min(rBase.g, rBase.b)));
    float rRocky = (1.0 - gGreen) * (1.0 - rIce);
    float rSteep = 1.0 - gN.y;
    // Around and above the treeline, where the Bernina granite shows: from
    // about 1950 m, gone again where the peaks are mostly ice and snow.
    float rAlp = smoothstep(1950.0, 2150.0, rElev) * (1.0 - smoothstep(3000.0, 3300.0, rElev));

    // One noise fetch; its r channel is 15 m blobs, g 30 m, b 8 m, a 4 m.
    vec4 rN1 = texture2D(uLookNoise, gP / 60.0);
    float rBelow = uSnowline - vTerrain.z * ${TERRAIN_ELEVATION_RANGE.toFixed(1)};
    float rLee = clamp(0.5 - gN.z * 0.8, 0.0, 1.0);
    float rDriftN = (gA.b * 0.62 + rN1.r * 0.38) * 0.8 + rLee * 0.25 - rBelow / 900.0;
    rDriftN += fGully * 0.28 + fShut * 0.12 - fRidge * 0.18;
    // Derivatives before any branch: they are undefined inside one.
    float rDriftPx = fwidth(rDriftN);

    // Every change is a smooth ramp: drawn lines on a draped face read as masonry.
    float rFace = rRocky * smoothstep(0.3, 0.55, rSteep);
    if (rFace > 0.01) {
      float rS = (vLookWorld.y + dot(gP, vec2(0.21, -0.13)) + (rN1.g - 0.5) * 14.0) / 9.0;
      float rBand = floor(rS);
      float rTone = mix(lookHash(vec2(rBand, 3.7)), lookHash(vec2(rBand + 1.0, 3.7)), smoothstep(0.2, 0.8, fract(rS))) - 0.5;
      float rBlotch = rN1.r * 0.6 + rN1.b * 0.4 - 0.5;
      gCol = mix(gCol, ROCK_GRANITE * (0.8 + 0.2 * rN1.b), rFace * rAlp * 0.35);
      gCol *= 1.0 + rFace * (rTone * 0.14 + rBlotch * 0.2);
      gCol *= 1.0 + rFace * rBlotch * vec3(0.05, 0.0, -0.05);
    }

    // Scree as broken stone: jittered cells, each an angular stone with its
    // own tone and a face tipped its own way to the sun, with a faint gap to
    // some neighbours. Larger patches of 2.6 m vary the tone. The stones are
    // gone before they fall under a few pixels; pale scree counts as ice
    // above, so only glacier ice, bluer than red, is left out.
    float rLoose = (1.0 - gGreen) * (1.0 - smoothstep(0.01, 0.05, rBase.b - rBase.r)) * (1.0 - smoothstep(0.5, 0.75, rSteep));
    // Only where a stone is six pixels or more: past that the search costs more than it shows.
    float rStones = rLoose * (1.0 - smoothstep(0.06, 0.15, gFoot));
    if (rStones > 0.01) {
      // Points stay in the middle half of their cells, so the four cells round the nearest corner are enough to find a stone and its edge.
      vec2 rQ = gP / 0.9;
      vec2 rC = floor(rQ - 0.5);
      vec2 rF = rQ - rC;
      float rD1 = 8.0;
      float rD2 = 8.0;
      vec2 rNear = rC;
      for (int b = 0; b <= 1; b++) {
        for (int a = 0; a <= 1; a++) {
          vec2 o = vec2(float(a), float(b));
          vec2 dv = o + vec2(lookHash(rC + o), lookHash(rC + o + 17.3)) * 0.5 + 0.25 - rF;
          float dd = dot(dv, dv);
          if (dd < rD1) {
            rD2 = rD1;
            rD1 = dd;
            rNear = rC + o;
          } else if (dd < rD2) {
            rD2 = dd;
          }
        }
      }
      vec2 rTip = vec2(lookHash(rNear + 8.3), lookHash(rNear + 2.9)) - 0.5;
      vec3 rFaceN = normalize(vec3(rTip.x * 1.4, 1.0, rTip.y * 1.4));
      float rFaceLit = dot(rFaceN, uLookSun) - uLookSun.y;
      float rGap = smoothstep(0.0, 0.06 + gFoot * 1.2, sqrt(rD2) - sqrt(rD1));
      float rOpen = step(0.45, lookHash(rNear + 11.7));
      gCol *= 1.0 + rStones * ((lookHash(rNear + 5.1) - 0.5) * 0.3 + rFaceLit * 0.45);
      gCol *= 1.0 - rStones * 0.16 * rOpen * (1.0 - rGap);
    }
    float rPatch = rLoose * (1.0 - smoothstep(0.25, 0.6, gFoot));
    if (rPatch > 0.01) gCol *= 1.0 + rPatch * (lookHash(floor(gP / 2.6 + 17.0)) - 0.5) * 0.14;

    if (gGreen > 0.0 && gFoot < 0.3) {
      vec2 rTq = gP / 0.75;
      vec2 rTf = fract(rTq) - 0.5;
      float rTus = (lookHash(floor(rTq) + 41.0) - 0.5) * (1.0 - smoothstep(0.2, 0.5, length(rTf)));
      gCol *= 1.0 + gGreen * rTus * 0.16 * (1.0 - smoothstep(0.08, 0.3, gFoot));
    }

    // Dry grass and granite within about 100 m of the rocky lakes and over their
    // basin. The shore distance is filtered by hand like the lake bed's.
    float sBasin = rockBasin(vLookWorld);
    float sBand = 0.0;
    float sD = -1000.0;
    if (uLakeMap.w > 0.5 && all(greaterThan(gP, uShoreBox.xy)) && all(lessThan(gP, uShoreBox.zw))) {
      vec2 sUv = (gP - uLakeMap.xy) * uLakeMap.z;
      vec2 sT = sUv * uLakeMap.w - 0.5;
      vec2 sF = fract(sT);
      vec2 sBase = (floor(sT) + 0.5) / uLakeMap.w;
      float sStep = 1.0 / uLakeMap.w;
      sD = mix(
        mix(textureLod(uLakeSurface, sBase, 0.0).g, textureLod(uLakeSurface, sBase + vec2(sStep, 0.0), 0.0).g, sF.x),
        mix(textureLod(uLakeSurface, sBase + vec2(0.0, sStep), 0.0).g, textureLod(uLakeSurface, sBase + vec2(sStep), 0.0).g, sF.x),
        sF.y);
      sBand = (1.0 - smoothstep(40.0, 100.0, -sD + (rN1.g - 0.5) * 30.0)) * step(-109.0, sD);
    }
    float sArid = max(sBand, sBasin);
    if (sArid > 0.0) {
      float sDry = sArid * smoothstep(0.35 - 0.07 * sBasin, 0.6 - 0.07 * sBasin, rN1.g * 0.55 + gA.b * 0.45 + 0.08);
      gCol = mix(gCol, uLookDry * (0.86 + 0.28 * rN1.b), sDry * gGreen * 0.8);
      float sLuma = dot(gCol, vec3(0.3, 0.59, 0.11));
      gCol = mix(gCol, sLuma * ROCK_BASIN_TINT, sBasin * gGreen * 0.5);
      float sRock = smoothstep(0.56, 0.7, rN1.r * 0.65 + rN1.a * 0.35 + sBand * 0.1 * (1.0 - smoothstep(5.0, 30.0, -sD))
        + sBasin * (rSteep * 0.3 + (gA.b - 0.5) * 0.2 - 0.03));
      gCol = mix(gCol, ROCK_GRANITE * (0.74 + 0.26 * rN1.b), sRock * sArid * (0.85 - 0.15 * sBasin));
    }
    if (sD > -12.0) {
      // Pale gravel along the water only in patches, with dry grass reaching
      // the water between them, so it never reads as a stripe. The drawn
      // waterline is 2.5 m outside the mapped shore.
      float sGravel = (1.0 - smoothstep(2.0, 7.0, -sD - 2.5 + (rN1.a - 0.5) * 8.0 + (rN1.r - 0.5) * 6.0))
        * smoothstep(0.38, 0.6, rN1.b * 0.7 + rN1.g * 0.3);
      gCol = mix(gCol, ROCK_GRANITE * (0.72 + 0.28 * rN1.a), sGravel * 0.65);
    }

    // Snow lingers below the snowline in hollows and on north-facing ground (north is -z).
    lookDrift = step(0.0, rBelow) * smoothstep(0.52, 0.52 + 0.004 + rDriftPx, rDriftN) * smoothstep(0.72, 0.85, gN.y);
  }
`

export const ROCK_INSTANCE = /* glsl */ `
  diffuseColor.rgb *= 0.9 + 0.2 * (vFoliageHue + 0.5);
`
