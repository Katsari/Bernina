import { GALACTIC } from '../weather/night-sky'

/** Radians. About three times the real moon, so it reads at game resolutions. */
const MOON_RADIUS = 0.014

const galacticRow = (r: number) => `vec3(${GALACTIC.slice(r * 3, r * 3 + 3).map((v) => v.toFixed(10)).join(', ')})`

export const NIGHT_SKY_PARS = /* glsl */ `
  uniform vec4 uLookNight;
  uniform vec3 uLookMoon;
  uniform vec3 uLookMoonSun;
  uniform mat3 uLookStars;

  // pcg3d
  vec3 nightHash(uvec3 v) {
    v = v * 1664525u + 1013904223u;
    v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
    v ^= v >> 16u;
    v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
    return vec3(v) * (1.0 / 4294967296.0);
  }

  // At most one star per cell of a cube map, kept to the middle half of its
  // cell so only this pixel's own cell needs reading.
  vec3 nightStarLayer(vec3 e, float cells, float density, float px, float size, uint seed, float twinkle) {
    vec3 a = abs(e);
    int axis = a.x >= a.y && a.x >= a.z ? 0 : (a.y >= a.z ? 1 : 2);
    float major = axis == 0 ? e.x : (axis == 1 ? e.y : e.z);
    vec2 uv = (axis == 0 ? e.yz : (axis == 1 ? e.xz : e.xy)) / abs(major);
    vec2 cell = min(floor((uv * 0.5 + 0.5) * cells), cells - 1.0);
    uvec3 key = uvec3(uvec2(cell), uint(axis * 2) + (major > 0.0 ? 0u : 1u) + seed * 8u);
    vec3 h = nightHash(key);
    if (h.z > density) return vec3(0.0);
    vec2 suv = (cell + 0.25 + 0.5 * h.xy) / cells * 2.0 - 1.0;
    float sgn = sign(major);
    vec3 s = axis == 0 ? vec3(sgn, suv) : (axis == 1 ? vec3(suv.x, sgn, suv.y) : vec3(suv, sgn));
    float dist = length(e - normalize(s));
    float rMax = px * size * 2.1;
    if (dist > rMax * 5.0) return vec3(0.0);
    vec3 k = nightHash(key + uvec3(0u, 0u, 97u));
    float bright = k.x * k.x * k.x * k.x;
    float r = px * size * mix(1.0, 2.1, bright);
    float glow = exp(-dist * dist / (r * r)) + bright * 0.18 * exp(-dist / (r * 1.6));
    vec3 tint = mix(vec3(1.0, 0.86, 0.7), vec3(0.78, 0.87, 1.0), k.y);
    float tw = 1.0 + twinkle * sin(uLookNight.y * (1.3 + 2.6 * k.z) + k.z * 60.0);
    return tint * mix(0.22, 1.9, bright) * glow * tw;
  }
`

/** Reads \`d\` and \`skyBehind\` from the dome's fragment block and adds to \`outgoingLight\`. */
export const NIGHT_SKY_FRAGMENT = /* glsl */ `
  if ((uLookNight.x > 0.001 || uLookNight.w > 0.001) && d.y > -0.02) {
    float toMoon = dot(d, uLookMoon);
    float px = max(length(fwidth(d)) * 0.7, 1e-4);
    float lum = dot(skyBehind, vec3(0.2126, 0.7152, 0.0722));
    float vis = uLookNight.x * (1.0 - smoothstep(0.05, 0.24, lum));
    vis *= smoothstep(-0.01, 0.03, d.y) * mix(0.4, 1.0, smoothstep(0.0, 0.35, d.y));
    vis *= 1.0 - 0.85 * uLookNight.z * smoothstep(0.8, 0.995, toMoon);
    if (vis > 0.002) {
      vec3 e = uLookStars * d;
      vec3 g = vec3(dot(${galacticRow(0)}, e), dot(${galacticRow(1)}, e), dot(${galacticRow(2)}, e));
      float l = atan(g.y, g.x);
      float centre = 0.25 * (1.0 + cos(l)) * (1.0 + cos(l));
      float w = mix(0.12, 0.24, centre);
      float band = exp(-g.z * g.z / (w * w));
      if (band > 0.01) {
        // Level 0: atan jumps at the anticentre, which would pick a tiny mip along it.
        vec4 n = textureLod(uLookNoise, vec2(l * (3.0 / 6.2831853), g.z * 1.4) + vec2(0.13, 0.41), 0.0);
        float clumps = 0.25 + 1.1 * smoothstep(0.3, 0.75, n.r * 0.65 + n.g * 0.35);
        float rift = exp(-pow((g.z + 0.05 * (n.b - 0.5)) / 0.035, 2.0)) * smoothstep(-0.3, 0.6, cos(l));
        vec3 mw = mix(vec3(0.6, 0.7, 0.98), vec3(1.0, 0.86, 0.68), centre);
        outgoingLight += mw * band * mix(0.35, 1.0, centre) * clumps * (1.0 - 0.6 * rift) * 0.065 * vis;
      }
      float twinkle = uLookCloudDetail > 0.5 ? mix(0.4, 0.18, smoothstep(0.0, 0.5, d.y)) : 0.0;
      vec3 stars = nightStarLayer(e, 14.0, 0.5, px, 1.3, 1u, twinkle);
      if (uLookCloudDetail > 0.5 && vis > 0.05) stars += nightStarLayer(e, 52.0, 0.2 + 0.3 * band, px, 0.85, 0u, twinkle);
      outgoingLight += stars * vis;
    }

    float moonShow = uLookNight.w * smoothstep(-0.02, 0.01, d.y);
    if (toMoon > 0.95) {
      float near = toMoon - 1.0;
      outgoingLight += vec3(0.5, 0.6, 0.82) * (exp(near * 1200.0) * 0.1 + exp(near * 90.0) * 0.025) * uLookNight.z * smoothstep(-0.02, 0.05, d.y);
    }
    if (toMoon > 0.999 && moonShow > 0.0) {
      vec3 off = d - uLookMoon * toMoon;
      float rr = length(off) / ${MOON_RADIUS};
      float edge = 1.0 - smoothstep(1.0 - 1.5 * px / ${MOON_RADIUS}, 1.0, rr);
      if (edge > 0.0) {
        float z = sqrt(max(1.0 - rr * rr, 0.0));
        vec3 nrm = off / ${MOON_RADIUS} - uLookMoon * z;
        float lit = smoothstep(-0.05, 0.12, dot(nrm, uLookMoonSun));
        vec3 right = normalize(cross(uLookMoon, vec3(0.0, 1.0, 0.0)));
        vec2 mp = vec2(dot(off, right), dot(off, cross(right, uLookMoon))) / ${MOON_RADIUS};
        vec4 sea = textureLod(uLookNoise, mp * 0.3 + vec2(0.31, 0.67), 0.0);
        vec3 moon = vec3(1.0, 0.95, 0.84) * 1.4 * mix(0.78, 1.0, smoothstep(0.3, 0.7, sea.r * 0.6 + sea.g * 0.4)) * mix(0.85, 1.0, z);
        vec3 shade = skyBehind + vec3(0.01, 0.014, 0.024);
        outgoingLight = mix(outgoingLight, mix(shade, moon, lit), edge * moonShow);
      }
    }
  }
`
