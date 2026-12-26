/**
 * The streamed terrain as a gouache node material. Each fragment weighs
 * eight grounds (meadow, dry grass, rock, scree, gravel, moraine, snow,
 * glacier ice) from the baked land cover, its slope, the snow line and the
 * glacier colour the chunk builder painted. Each ground is a palette colour
 * carrying the strokes of its painted kit texture (`terrain/painted-ground.ts`),
 * read at two scales so it never repeats visibly and tri-planar on rock, and
 * broken into broad colour fields, a few metres to hundreds of metres
 * across. The textures are flat paint with no light in them; snow
 * takes its wind-shaped texture on slopes and away from the sun; far forest
 * floor reads as painted treetops. The palette warms south along the line;
 * bare rock is cut into lit planes, coloured by where each faces and
 * crossed by strata (`lib/rock-planes.ts`), with ochre lichen;
 * snow's shade turns blue-violet. A brush texture fixed to the world
 * (`lib/brush.ts`) nudges colour and normal, and small relief fades with
 * distance. Far ground takes the corridor's baked stroke painting
 * (`terrain/painted-strokes.ts`) as a lightness over its live colour.
 *
 * Two roles share one shading: `chunk` for the coarse grid, which sinks its
 * vertices under a drawn swissALTI3D patch so the patch shows, and `patch`
 * for the patches, which fade their relief out toward undrawn neighbours so
 * the seam holds.
 *
 * Both roles leave out the ground inside the tunnel tube nearest the camera
 * (`track/tube-cut.ts`), where the heightfield ramps up through a mouth.
 */
import { Color, MeshBasicNodeMaterial, type DataArrayTexture, type DataTexture, type Vector4 } from 'three/webgpu'
import { Discard, Fn, If, Loop, abs, attribute, cameraPosition, dFdx, dFdy, cameraViewMatrix, clamp, dot, float, floor, fract, fwidth, int, ivec2, length, max, min, mix, modelWorldMatrix, normalWorldGeometry, normalize, pow, positionLocal, positionView, positionWorld, property, select, smoothstep, step, texture, textureLoad, uniform, uniformArray, vec2, vec3, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { WORLD } from '../../geo'
import { carHeadlightPool, carUnderbodyShadow } from './car'
import { palette } from '../../palette'
import { TERRAIN_ATTRIBUTE } from '../../terrain/attributes'
import { CAR_TRACK_STAMPS, type FrameUniforms } from '../../lighting/frame-uniforms'
import { TUBE_CUT_FLOOR, TUBE_CUT_HALF, TUBE_CUT_POINTS, TUBE_CUT_RUNS } from '../../track/tube-cut'
import { TUBE } from '../../track/tunnel-plan'
import { wetColour, wetShare } from './lib/wet'
import { PAINTED_GROUND, type PaintedGround } from '../../terrain/painted-ground'
import { STROKE_GRID, STROKE_RATIO, STROKE_TILES } from '../../terrain/painted-strokes'
import { facedColour, rockPlanes, strataNormal, strataTone } from './lib/rock-planes'
import { brushMark, fixedStrokes, type PlaneGradient, type WorldGradient } from './lib/brush'
import { southShare } from './lib/south'
import { paintedMeadow } from './lib/meadow'
import { chooseVariant, paintedCells, type PaintRead, type VariantChoice } from './lib/ground-cells'
import { MEADOW_FIELD, MEADOW_TINTS, ROCK_FIELD, ROCK_TINTS, SOUTH_FROM_ACROSS, STEEP_FROM_UP } from '../../terrain/ground-variants'
import { GouacheMaterial } from './lib/gouache-light'
import { SURFACES_LOOK } from '../../painterly/look/surfaces'
import { lookColours, lookNumbers } from './lib/look-uniforms'
import type { MaterialHandle } from './handle'
import { perFrame } from './lib/per-frame'
import { keepMotion } from './lib/motion'

/** Values that set texture scales, read when the material is built. */
const BUILT = SURFACES_LOOK.terrain
const LOOK = lookNumbers(SURFACES_LOOK.terrain)
const SOUTH = lookNumbers(SURFACES_LOOK.south)
const COLOURS = lookColours(SURFACES_LOOK.colours)
const ROCK = lookNumbers(SURFACES_LOOK.rock)

/** The per-vertex relief a patch carries over the coarse grid, metres. */
export const DETAIL_ATTRIBUTE = 'detailRelief'
/** Coarse vertices under a drawn patch sink this far, metres, well under any relief. */
export const DETAIL_SINK_METRES = 200

/** What the detail streamer writes and the material reads. The streamer owns the texture. */
export interface TerrainDetailInputs {
  /** One texel per detail tile: 0 not drawn, 0.5 drawn next to a tile that is not, 1 drawn with its whole 3 by 3 block. */
  mask: DataTexture
  /** Box half size in metres, heightmap pixels per metre, heightmap pixels per detail tile, tiles per side. */
  map: Vector4
  /** Heightmap pixels over which a patch fades to the coarse grid at an undrawn neighbour. */
  fadePixels: number
}

export type TerrainRole = 'chunk' | 'patch'

/** Vertex position with the chunk sunk under drawn patches, or a patch's relief faded at undrawn neighbours. */
function terrainPosition(detail: TerrainDetailInputs, role: TerrainRole): Node<'vec3'> {
  const map = perFrame(uniform(detail.map))
  const fade = perFrame(uniform(detail.fadePixels))
  const mask = texture(detail.mask)

  const drawn = (tile: Node<'vec2'>) => {
    const grid = map.w
    const inside = step(0, tile.x).mul(step(0, tile.y)).mul(step(tile.x, grid.sub(1))).mul(step(tile.y, grid.sub(1)))
    const at = ivec2(clamp(tile, vec2(0), vec2(grid.sub(1))))
    return textureLoad(mask.value, at).r.mul(inside)
  }

  return Fn(() => {
    const world = modelWorldMatrix.mul(vec4(positionLocal, 1)).xyz
    // Heightmap pixel coordinates, the same sums as `DetailField.fadeAt`.
    const pixel = world.xz.add(map.x).mul(map.y).sub(0.5)
    const tile = pixel.div(map.z)
    if (role === 'chunk') {
      // Sunk only when every tile touching the vertex is drawn, so a vertex on the border keeps its height.
      const e = float(0.01).div(map.z)
      const on = step(0.25, drawn(floor(tile.add(vec2(e.negate(), e.negate())))))
        .mul(step(0.25, drawn(floor(tile.add(vec2(e, e.negate()))))))
        .mul(step(0.25, drawn(floor(tile.add(vec2(e.negate(), e))))))
        .mul(step(0.25, drawn(floor(tile.add(vec2(e, e))))))
      return positionLocal.sub(vec3(0, on.mul(DETAIL_SINK_METRES), 0))
    }
    const cell = floor(tile)
    let nearest: Node<'float'> = float(1e9)
    for (let r = -1; r <= 1; r++) {
      for (let c = -1; c <= 1; c++) {
        const neighbour = cell.add(vec2(c, r))
        const low = neighbour.mul(map.z)
        const off = max(max(low.sub(pixel), pixel.sub(low).sub(map.z)), vec2(0))
        nearest = min(nearest, select(drawn(neighbour).lessThan(0.25), length(off), float(1e9)))
      }
    }
    const relief = attribute<'float'>(DETAIL_ATTRIBUTE, 'float')
    return positionLocal.sub(vec3(0, relief.mul(float(1).sub(smoothstep(0, fade, nearest))), 0))
  })()
}

/**
 * For the coarse chunk meshes drawn only into the shadow maps: position
 * alone, sunk under drawn patches like the chunks, so the patches cast there.
 */
export function createTerrainCasterMaterial(detail: TerrainDetailInputs): MaterialHandle<MeshBasicNodeMaterial> {
  const material = new MeshBasicNodeMaterial()
  material.name = 'terrain-caster'
  material.positionNode = terrainPosition(detail, 'chunk')
  keepMotion(material)
  return { material, dispose: () => material.dispose() }
}

/** The painted ground and what the ground is made of, owned by the terrain system. */
export interface TerrainSurfaceInputs {
  /** The painted ground textures, one layer each in `PAINTED_GROUND` order, display sRGB. */
  ground: DataArrayTexture
  /** The baked stroke painting, one red layer per `STROKE_TILES` tile, lightness ratios as `STROKE_RATIO` bytes. */
  strokes: DataArrayTexture
  /** `landcover.png`: bare rock, loose stone, the moraine share of it, dry grass. */
  landCover: DataTexture
  /** Side of the square the land cover spans, centred on the world origin, metres. */
  boxMetres: number
}

/**
 * Winter wind strips snow from high crests and from steep faces turned to
 * the north-west storms, and drops it in the lee: as a loss of steepness the
 * snow can hold. Only above the trees, from the first height to full at the second.
 */
const WIND_SCOUR = { ridge: 0.42, face: 0.22, from: 1900, full: 2500 } as const
/** Unit direction, world x and z, the winter storms blow from: north-west. */
const WIND_FROM = [-Math.SQRT1_2, -Math.SQRT1_2] as const
/** Snow lies up to this steepness (the y of the normal) and slides off past the second. */
const SNOW_HOLD = [0.48, 0.74] as const
/** How much lower snow lies on a slope facing due north, and in a hollow, metres. */
const SNOW_NORTH_METRES = 140
const SNOW_HOLLOW_METRES = 120
/** Direction of the long field strokes, radians from world +x. */
const FIELD_STROKE_ANGLE = 0.5
/** On a glacier the snow reaches this far below the snow line, as old firn. */
const FIRN_METRES = 260
/** Cosine and sine of the light's elevation the snow's own shade is laid from: 30 degrees, low enough that slopes turned from it read. */
const SNOW_KEY_LOW = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)] as const
/** Height above the snow line over which old snow is still wet at its edge, metres. */
const SNOW_MELT_METRES = 60
/** The pale sunny rock is painted in big blocks that read as a dry-stone wall when small, so it is laid this much larger. */
const SUNNY_ROCK_SCALE = 1.8
/** Kit layers of the rock and meadow variants, in `ground-variants.ts` order. */
const ROCK_LAYERS = ['rockB', 'rockA', 'rockC'] as const satisfies readonly PaintedGround[]
const MEADOW_LAYERS = ['meadowB', 'meadow', 'meadowC'] as const satisfies readonly PaintedGround[]

/**
 * The terrain material. Each ground's painted textures, the brush and the
 * baked strokes are read only where they show: inside branches on the
 * ground's weight and the brush's reach, with screen derivatives taken
 * before the branches, since the GPU cannot take them inside one.
 */
export function createTerrainMaterial(
  frame: FrameUniforms,
  detail: TerrainDetailInputs,
  surfaces: TerrainSurfaceInputs,
  role: TerrainRole,
): MaterialHandle<GouacheMaterial> {
  const material = new GouacheMaterial(frame)
  material.name = `terrain-${role}`
  material.positionNode = terrainPosition(detail, role)
  keepMotion(material)

  // Written by the colour, read by the normal, occlusion, gloss, sparkle and shade.
  const tiltOut = property('vec3', 'terrainTilt')
  const cavityOut = property('float', 'terrainCavity')
  const iceOrSnowOut = property('float', 'terrainSnow')
  const wetGlossOut = property('float', 'terrainWetGloss')
  const snowSparkleOut = property('vec3', 'terrainSnowSparkle')

  material.colorNode = Fn(() => {
    const p = positionWorld.toVar()
    const dpx = dFdx(positionWorld).toVar()
    const dpy = dFdy(positionWorld).toVar()
    const ground = attribute<'vec3'>('color', 'vec3').toVar()
    const terrain = attribute<'vec4'>(TERRAIN_ATTRIBUTE, 'vec4').toVar()
    const normal = normalWorldGeometry.toVar()
    const up = normal.y
    const elevation = p.y.add(WORLD.elevationOffset)
    const lookup = (metres: number) => frame.noise.sample(positionWorld.xz.div(metres))
    const broadNoise = lookup(1520).toVar()
    const broad = broadNoise.r.mul(2).sub(1)
    const patch = lookup(760).g.mul(2).sub(1)
    const mid = lookup(331).toVar()
    const near = lookup(97).toVar()
    const small = lookup(BUILT.patchMetres * 16).a.mul(2).sub(1)
    const gully = smoothstep(0.15, 0.5, terrain.w).mul(0.2).add(0.8).toVar()
    const eye = length(positionView).toVar()
    const footprint = fwidth(positionWorld.x).add(fwidth(positionWorld.z)).toVar()
    const pick = mid.a
    const flat2 = { dx: dpx.xz, dy: dpy.xz }

    const value = broad.mul(LOOK.fieldBroad).add(patch.mul(LOOK.fieldMid)).add(small.mul(LOOK.fieldSmall)).add(1).toVar()
    // Long strokes laid one way, as one hand paints a field: one read, where following the fall line takes two.
    const streak = fixedStrokes(p.xz, FIELD_STROKE_ANGLE, LOOK.fieldStrokeWidth, LOOK.fieldStrokeLength, false, flat2).toVar()
    // Far off the strokes shrink under a pixel and average out, so a set eight times larger breaks the edges there.
    const farStreak = float(0).toVar()
    const farShare = smoothstep(0.6, 2.5, footprint).toVar()
    If(farShare.greaterThan(0), () => {
      farStreak.assign(fixedStrokes(p.xz, FIELD_STROKE_ANGLE + 0.4, LOOK.fieldStrokeWidth.mul(8), LOOK.fieldStrokeLength.mul(8), false, flat2))
    })
    const streakEdge = mix(streak, farStreak, farShare).mul(LOOK.edgeStroke).toVar()
    const calm = float(1).sub(smoothstep(LOOK.paintCalmFrom, LOOK.paintCalmTo, eye)).mul(float(1).sub(LOOK.paintCalmShare)).add(LOOK.paintCalmShare).toVar()
    const dryField = broad.mul(0.35).add(patch.mul(0.25)).add(small.mul(0.15)).add(0.3).toVar()

    const box = float(surfaces.boxMetres)
    const coverUv = p.xz.add(box.mul(0.5)).div(box)
    const inBox = step(0, coverUv.x).mul(step(0, coverUv.y)).mul(step(coverUv.x, 1)).mul(step(coverUv.y, 1)).toVar()
    const cover = texture(surfaces.landCover, coverUv).mul(inBox).toVar()
    const edge = mid.g.mul(0.6).add(near.b.mul(0.4)).sub(0.5)
    const edge2 = mid.r.mul(0.5).add(near.a.mul(0.5)).sub(0.5)
    const glacier = smoothstep(0.1, 0.2, ground.b.sub(ground.r)).mul(inBox).toVar()
    const steepRock = float(1).sub(smoothstep(0.64, 0.74, up))
    // Far off a land cover edge is a few pixels wide and reads as a cut-out shape; it widens into a gradient the strokes break.
    const soft = smoothstep(LOOK.edgeSoftFrom, LOOK.edgeSoftTo, eye).mul(LOOK.edgeSoftFar).toVar()
    const coverStep = (from: number, to: number, x: Node<'float'>) => smoothstep(soft.negate().add(from), soft.add(to), x)
    const rock = max(coverStep(0.42, 0.58, cover.r.add(edge.mul(0.55)).add(streakEdge)), steepRock).mul(float(1).sub(glacier)).toVar()
    const looseCover = coverStep(0.34, 0.52, cover.g.add(edge2.mul(0.45)).add(streakEdge)).toVar()
    const loose = looseCover.mul(float(1).sub(rock)).mul(float(1).sub(glacier)).toVar()
    const flat = smoothstep(0.93, 0.985, up)
    const moraineShare = smoothstep(0.25, 0.6, cover.b).toVar()
    const dry = coverStep(0.5, 0.7, cover.a.add(edge.mul(0.4)).add(streakEdge)).mul(clamp(float(1).sub(rock).sub(loose), 0, 1)).mul(float(1).sub(glacier)).toVar()

    // Which rock and meadow variant shows, from the landform; taken here, outside any branch, since the edges need screen derivatives.
    const flatAcross = max(length(normal.xz), 1e-3)
    const shape = {
      south: normal.z.div(flatAcross).mul(smoothstep(SOUTH_FROM_ACROSS[0], SOUTH_FROM_ACROSS[1], flatAcross)),
      steep: smoothstep(STEEP_FROM_UP[0], STEEP_FROM_UP[1], up),
      ridge: terrain.w.sub(0.5),
      dry: cover.a,
      broad: broadNoise.r,
      fine: mid.a,
    }
    const rockKind = chooseVariant(ROCK_FIELD, shape)
    const meadowKind = chooseVariant(MEADOW_FIELD, shape)

    const snowLine = frame.snowLineY.add(WORLD.elevationOffset)
    const across = max(length(normal.xz), 1e-3)
    const north = normal.z.negate().div(across).mul(smoothstep(0.02, 0.2, across))
    const hollow = float(0.5).sub(terrain.w)
    const wander = broadNoise.b.sub(0.5).mul(160).add(mid.g.sub(0.5).mul(70)).add(near.b.sub(0.5).mul(24))
    const lift = elevation.add(wander).add(north.mul(SNOW_NORTH_METRES)).add(hollow.mul(SNOW_HOLLOW_METRES)).toVar()
    const rib = max(terrain.w.sub(0.5), 0).mul(0.2)
    const windward = normal.x.mul(WIND_FROM[0]).add(normal.z.mul(WIND_FROM[1])).div(across).mul(float(1).sub(smoothstep(0.86, 0.98, up))).max(0)
    const crest = smoothstep(0.56, 0.85, terrain.w).mul(near.r.mul(0.5).add(0.75))
    const scour = crest.mul(WIND_SCOUR.ridge).add(windward.mul(WIND_SCOUR.face))
      .mul(smoothstep(WIND_SCOUR.from, WIND_SCOUR.full, elevation)).mul(frame.season.y)
    const thin = near.g.sub(0.5).mul(0.16).add(mid.b.sub(0.5).mul(0.1)).sub(rib).sub(cover.r.mul(0.04)).mul(float(1).sub(frame.snowDust.mul(0.6))).sub(scour)
    const hold = smoothstep(SNOW_HOLD[0], SNOW_HOLD[1], up.add(thin))
    const snowOpen = smoothstep(snowLine.sub(25), snowLine.add(25), lift).mul(hold)
    const firn = smoothstep(snowLine.sub(FIRN_METRES), snowLine.sub(FIRN_METRES - 80), lift)
    const snow = max(snowOpen.mul(float(1).sub(glacier)), firn.mul(glacier)).toVar()
    const ice = glacier.mul(float(1).sub(firn)).toVar()
    const open = float(1).sub(snow).sub(ice).max(0).toVar()
    iceOrSnowOut.assign(snow.add(ice).min(1))

    const rawWeights = [
      clamp(float(1).sub(rock).sub(loose).sub(dry), 0, 1).mul(open),
      dry.mul(open),
      rock.mul(open),
      loose.mul(float(1).sub(moraineShare)).mul(float(1).sub(flat)).mul(open),
      loose.mul(float(1).sub(moraineShare)).mul(flat).mul(open),
      loose.mul(moraineShare).mul(open),
      snow,
      ice,
    ]
    // Height-biased splat weights let rock ribs protrude and snow settle into hollows instead of muddily cross-fading.
    const splatDepth = mix(float(0.22), float(0.42), smoothstep(90, 520, eye))
    const splatHeights = [
      float(0.18).add(near.r.mul(0.14)),
      float(0.16).add(near.g.mul(0.14)),
      float(0.38).add(near.b.mul(0.24)).add(max(terrain.w.sub(0.5), 0).mul(0.24)),
      float(0.24).add(near.r.mul(0.2)),
      float(0.22).add(near.g.mul(0.18)),
      float(0.25).add(near.b.mul(0.2)),
      float(0.26).add(max(float(0.5).sub(terrain.w), 0).mul(0.26)).add(near.a.mul(0.16)),
      float(0.34).add(near.b.mul(0.18)),
    ]
    const scores = rawWeights.map((w, idx) => w.add(splatHeights[idx]!.sub(0.25).mul(0.36).mul(smoothstep(0, 0.18, w))).toVar())
    const maxScore = scores.reduce<Node<'float'>>((best, s) => max(best, s), float(0)).toVar()
    const weights = rawWeights.map((w, idx) => max(scores[idx]!.sub(maxScore.sub(splatDepth)), 0).mul(smoothstep(0, 0.02, w)).toVar())
    const total = weights.reduce<Node<'float'>>((sum, w) => sum.add(w), float(1e-4)).toVar()
    const mixed = vec3(0).toVar()
    const kit = surfaces.ground
    const paint = (ratio: Node<'vec3'>) => mix(vec3(1), ratio, LOOK.groundPaint)
    const calmPaint = (ratio: Node<'vec3'>) => mix(vec3(1), ratio, LOOK.groundPaint.mul(calm))
    const plane = (layer: PaintedGround, metres: Node<'float'>, over: PaintedGround = layer) => paintedPlane(kit, layer, p.xz, flat2, metres, pick, over)
    const cells = (read: PaintRead, metres: Node<'float'>) => paintedCells(read, p.xz, flat2, metres)
    const value3 = (v: Node<'vec3'>) => v.mul(value)

    // Turf, dry grass and the forest floor: calm fields of a few tones, carrying long strokes, with the kit's strokes near the eye.
    If(weights[0]!.add(weights[1]!).greaterThan(0), () => {
      const forestFloor = float(1).sub(smoothstep(0.22, 0.3, ground.g)).mul(smoothstep(1.6, 2.1, ground.g.div(max(ground.r, 1e-3)))).toVar()
      const fieldNoise = mid.b.sub(0.5).mul(0.8).add(near.r.sub(0.5).mul(0.5)).add(broad.mul(0.2)).add(streakEdge)
      const fieldTone = smoothstep(-0.2, -0.15, fieldNoise).add(smoothstep(0.15, 0.2, fieldNoise)).sub(1)
      const fieldShift = vec3(1).add(vec3(1.1, 0.9, 0.3).mul(fieldTone).mul(LOOK.fieldTone)).mul(streak.mul(LOOK.fieldStroke).add(1))
      const meadowTint = meadowKind.shares
      const tintDry = dot(meadowTint, vec3(MEADOW_TINTS[0].dry, MEADOW_TINTS[1].dry, MEADOW_TINTS[2].dry))
      const tintValue = dot(meadowTint, vec3(MEADOW_TINTS[0].value, MEADOW_TINTS[1].value, MEADOW_TINTS[2].value))
      // Winter turf the wind has bared is dormant: tawny, never summer green.
      const winterTurf = COLOURS.meadowWinter.mul(dryField.mul(0.16).add(0.92))
      const meadowColour = mix(paintedMeadow(p, dryField.add(tintDry)), winterTurf, frame.season.y).mul(fieldShift).mul(tintValue).toVar()
      const turfHue = LOOK.meadowHue
      const meadowPaint = vec3(1).toVar()
      If(calm.greaterThan(0), () => {
        meadowPaint.assign(cells(variantRead(kit, MEADOW_LAYERS, meadowKind), LOOK.meadowMetres))
      })
      const tops = smoothstep(LOOK.forestTopFrom, LOOK.forestTopTo, eye).toVar()
      const floorColour = mix(linear(palette.forestFloor), COLOURS.coniferDeep, 0.5).toVar()
      If(tops.greaterThan(0).and(forestFloor.greaterThan(0)).and(weights[0]!.greaterThan(0)), () => {
        floorColour.assign(mix(floorColour, COLOURS.conifer.mul(paint(plane('forestTop', LOOK.forestTopMetres))), tops))
      })
      const turf = mix(meadowColour.mul(calmPaint(fewerHues(meadowPaint, turfHue))), floorColour, forestFloor)
      const meadow = turf.mul(value).mul(gully)
      const dryGrass = mix(linear(palette.dryGrass), meadowColour, 0.55).mul(calmPaint(fewerHues(meadowPaint, turfHue))).mul(value).mul(gully)
      mixed.addAssign(meadow.mul(weights[0]!).add(dryGrass.mul(weights[1]!)))
    })

    // Bedrock: lit planes coloured by where each faces, broad strata, warm ochre lichen on faces open to the sky.
    const planeTilt = vec3(0).toVar()
    const planeCrack = float(0).toVar()
    If(weights[2]!.greaterThan(0), () => {
      const strata = strataNormal(broadNoise)
      const planes = rockPlanes(p, normal, terrain.w, looseCover, footprint, eye)
      planeTilt.assign(planes.tilt)
      planeCrack.assign(planes.crack)
      const faced = normalize(normal.add(planeTilt)).toVar()
      const lichenUv = p.xz.div(BUILT.lichenMetres * 8)
      const lichenNoise = frame.noise.sample(lichenUv).grad(dpx.xz.div(BUILT.lichenMetres * 8), dpy.xz.div(BUILT.lichenMetres * 8)).g
      const lichenPatch = smoothstep(0.62, 0.7, lichenNoise.add(mid.b.sub(0.5).mul(0.2)))
      const lichen = lichenPatch.mul(smoothstep(-0.2, 0.4, faced.y)).mul(LOOK.lichen)
      const south = southShare(p)
      const tint = rockKind.shares
      const rockTint = vec3Of(ROCK_TINTS[0]).mul(tint.x).add(vec3Of(ROCK_TINTS[1]).mul(tint.y)).add(vec3Of(ROCK_TINTS[2]).mul(tint.z))
      // Far off the kit's strokes fade and the variants' flat tints carry the rock as large painted shapes.
      const rockShown = float(1).sub(smoothstep(min(LOOK.rockPaintFrom, ROCK.strokesFrom), min(LOOK.rockPaintTo, ROCK.strokesTo), eye)).toVar()
      const rockPaint = vec3(1).toVar()
      If(rockShown.greaterThan(0), () => {
        const metres = select(rockKind.index.equal(int(2)), LOOK.rockMetres.mul(SUNNY_ROCK_SCALE), LOOK.rockMetres)
        const ratio = paintedTriplanar(variantRead(kit, ROCK_LAYERS, rockKind), p, { dx: dpx, dy: dpy }, normal, metres)
        rockPaint.assign(mix(vec3(1), ratio, LOOK.groundPaint.mul(ROCK.strokes).mul(rockShown)))
      })
      const wall = mix(COLOURS.rock, COLOURS.lichen, south.mul(SOUTH.rockWarmth)).mul(rockTint).mul(strataTone(p, strata))
      // Fine Alpine granite mineral and fracture variation so rock walls look natural instead of flat polygonal blocks.
      const mineral = near.r.mul(0.5).add(near.b.mul(0.5)).sub(0.5).mul(0.14).add(mid.g.sub(0.5).mul(0.1)).add(1)
      const rockColour = facedColour(wall, faced.y, terrain.w, elevation, snowLine, near.g).mul(rockPaint).mul(mineral)
      const bedrock = mix(rockColour, COLOURS.lichen, lichen).mul(value).mul(float(1).sub(planeCrack.mul(ROCK.crack).mul(0.25)))
      mixed.addAssign(bedrock.mul(weights[2]!))
    })

    // Scree, gravel and moraine share one painted texture.
    If(weights[3]!.add(weights[4]!).add(weights[5]!).greaterThan(0), () => {
      const screePaint = vec3(1).toVar()
      If(calm.greaterThan(0), () => {
        screePaint.assign(calmPaint(plane('scree', LOOK.screeMetres)))
      })
      // On gentle slopes loose stone lies among dry turf, so it takes some of the turf's warmth and reads as a tone, not a grey patch.
      const turfed = smoothstep(0.8, 0.95, up).mul(0.1)
      const scree = mix(COLOURS.scree, linear(palette.dryGrass), turfed).mul(screePaint).mul(value)
      const gravel = mix(linear(palette.gravel), COLOURS.scree, 0.5).mul(screePaint).mul(value.mul(0.5).add(0.5))
      const moraine = value3(mix(mix(linear(palette.moraine), COLOURS.scree, 0.4), linear(palette.dryGrass), turfed).mul(screePaint))
      mixed.addAssign(scree.mul(weights[3]!).add(gravel.mul(weights[4]!)).add(moraine.mul(weights[5]!)))
    })

    // Snow, its wind-shaped waves painted blue-violet on slopes and on faces turned from the sun.
    If(weights[6]!.greaterThan(0), () => {
      const melt = float(1).sub(smoothstep(snowLine.sub(10), snowLine.add(SNOW_MELT_METRES), lift))
        .mul(float(1).sub(glacier)).mul(float(1).sub(frame.snowDust.mul(0.85)))
      const crevasses = min(ground.div(linear(palette.glacier)), vec3(1))
      const slopeDrift = float(1).sub(smoothstep(0.88, 0.985, up)).mul(near.a.mul(0.6).add(0.4)).mul(LOOK.snowWind)
      const shadeDrift = float(1).sub(smoothstep(-0.1, 0.3, dot(normal, frame.sunDirection))).mul(LOOK.snowAway)
      const snowPaint = paint(mix(plane('snow', LOOK.snowMetres), plane('snow2', LOOK.snowMetres, 'snow'), max(slopeDrift, shadeDrift).min(1)))
      // Under a grey sky the light alone leaves snow flat, so its paint carries the landform: faces turned from a low light on the sun's side, and the peaks' shadows, go blue.
      const azimuth = normalize(vec2(frame.solarDirection.x, frame.solarDirection.z).add(vec2(1e-4, 0)))
      const key = vec3(azimuth.x.mul(SNOW_KEY_LOW[0]), SNOW_KEY_LOW[1], azimuth.y.mul(SNOW_KEY_LOW[0]))
      const away = float(1).sub(smoothstep(-0.15, 0.55, dot(normal, key)))
      const shadowUv = p.xz.mul(frame.mountainShadowScale).add(0.5)
      const peaks = frame.mountainShadow.sample(shadowUv).level(float(0))
      const inMap = float(1).sub(smoothstep(0.485, 0.5, max(abs(shadowUv.x.sub(0.5)), abs(shadowUv.y.sub(0.5)))))
      const castShade = mix(peaks.r, peaks.g, frame.mountainShadowBlend).mul(inMap)
      // Bridge the 160 to 560 m winter tree shadow gap between cascaded shadows and impostor foot shadows.
      const treeZone = float(1).sub(smoothstep(0.22, 0.3, ground.g)).mul(smoothstep(1.6, 2.1, ground.g.div(max(ground.r, 1e-3))))
      const midBand = smoothstep(130, 185, eye).mul(float(1).sub(smoothstep(520, 620, eye)))
      const treeSpot = frame.noise.sample(p.xz.add(azimuth.mul(6)).div(26)).level(float(0)).r
      const midTreeShade = smoothstep(0.34, 0.68, treeSpot).mul(treeZone).mul(midBand).mul(frame.season.y).mul(smoothstep(0.05, 0.2, frame.solarDirection.y)).mul(0.85)
      const form = max(max(away, castShade), midTreeShade).mul(LOOK.snowForm).mul(mix(0.62, 1, frame.paintMood.z))
      const snowShade = mix(vec3(1), COLOURS.snowShade.div(max(COLOURS.snow, vec3(1e-4))), form)
      const snowColour = COLOURS.snow.mul(snowPaint).mul(snowShade).mul(mix(vec3(1), crevasses, glacier)).mul(mix(vec3(1), vec3(0.78, 0.8, 0.84), melt.mul(0.8)))
      mixed.addAssign(snowColour.mul(weights[6]!))
    })

    mixed.addAssign(COLOURS.glacierIce.mul(ground.div(linear(palette.glacier)).min(vec3(1.1))).mul(weights[7]!))
    const painted = mixed.div(total)

    // The world-fixed brush: fine strokes near, broad ones further out, so the brushwork carries into the distance.
    const fineShown = float(1).sub(smoothstep(0.12, 0.35, footprint)).toVar()
    const wideShown = float(1).sub(smoothstep(1.5, 4, footprint)).toVar()
    const nearDetail = float(1).sub(smoothstep(LOOK.detailFrom, LOOK.detailTo, eye)).toVar()
    const brushValue = float(0).toVar()
    const brushTilt = vec3(0).toVar()
    If(fineShown.greaterThan(0), () => {
      const fine = brushMark(frame, p, normal, 1, { dx: dpx, dy: dpy })
      brushValue.addAssign(fine.value.mul(fineShown))
      brushTilt.addAssign(fine.tilt.mul(fineShown).mul(nearDetail))
    })
    If(wideShown.greaterThan(0), () => {
      const wide = brushMark(frame, p, normal, BUILT.farBrush, { dx: dpx, dy: dpy })
      brushValue.addAssign(wide.value.mul(wideShown))
      brushTilt.addAssign(wide.tilt.mul(wideShown))
    })
    // Subtle warm/cool pigment variation so grass and slopes stay natural without patchy colour splits.
    const pigmentShift = mix(vec3(0.98, 0.995, 1.02), vec3(1.02, 1.005, 0.97), smoothstep(-0.1, 0.1, brushValue))
    const broken = mix(vec3(1), pigmentShift, float(1).sub(weights[6]!.div(total).mul(0.75)))
    // Fine natural stone/scree grain on rocky slopes.
    const stony = weights[3]!.add(weights[4]!).div(total)
    const grain = near.r.mul(0.6).add(near.g.mul(0.4)).sub(0.5).mul(0.16).mul(stony).mul(float(1).sub(smoothstep(350, 2200, eye)))
    const brushed = painted.mul(brushValue.add(grain).add(1)).mul(broken)

    const rockShare = weights[2]!.div(total).toVar()
    const snowShare = weights[6]!.div(total).toVar()
    const microNear = float(1).sub(smoothstep(4, 18, eye)).toVar()
    const microTilt = vec3(0).toVar()
    If(microNear.greaterThan(0), () => {
      const m = frame.noise.sample(p.xz.div(1.7)).grad(dpx.xz.div(1.7), dpy.xz.div(1.7))
      microTilt.assign(vec3(m.r.sub(0.5), 0, m.g.sub(0.5)).mul(mix(0.16, 0.28, rockShare)).mul(microNear))
    })
    const snowForm = vec3(mid.r.sub(0.5), 0, mid.a.sub(0.5)).mul(0.22).add(vec3(near.g.sub(0.5), 0, near.r.sub(0.5)).mul(0.14)).mul(snow)
    const rockGrainTilt = vec3(near.r.sub(0.5), near.g.sub(0.5).mul(0.4), near.b.sub(0.5)).mul(0.24).mul(rockShare).mul(nearDetail)
    const baseTilt = planeTilt.mul(rockShare).add(rockGrainTilt).add(snowForm.mul(nearDetail)).add(brushTilt).add(microTilt).toVar()

    // Stamp darkened pressed tire ruts and raised rim tilt beneath Drive Mode wheels on soft snow, mud, or turf.
    const rutShade = float(0).toVar()
    const rutSoft = float(1).sub(rockShare).mul(float(1).sub(ice))
    If(frame.carTracksOn.greaterThan(0.5).and(rutSoft.greaterThan(0.05)).and(eye.lessThan(90)), () => {
      const rutTilt = vec2(0).toVar()
      Loop(CAR_TRACK_STAMPS, ({ i }) => {
        const stamp = frame.carTracks.element(i)
        If(stamp.z.greaterThan(0.02), () => {
          const d = p.xz.sub(stamp.xy)
          const r2 = dot(d, d)
          If(r2.lessThan(0.25), () => {
            const r = length(d)
            const groove = float(1).sub(smoothstep(0.14, 0.27, r)).mul(stamp.z).mul(stamp.w)
            const rim = smoothstep(0.18, 0.28, r).mul(float(1).sub(smoothstep(0.28, 0.44, r))).mul(stamp.z).mul(stamp.w)
            rutShade.assign(max(rutShade, groove))
            rutTilt.addAssign(d.div(max(r, 0.05)).mul(rim.sub(groove.mul(0.75))).mul(0.42))
          })
        })
      })
      baseTilt.addAssign(vec3(rutTilt.x, 0, rutTilt.y).mul(rutSoft))
    })
    tiltOut.assign(baseTilt)
    cavityOut.assign(float(1).sub(planeCrack.mul(rockShare).mul(ROCK.crack).min(0.35)))

    // View-dependent snow micro-crystal sparkle on sunlit powder up to 60 m.
    const sparkle = vec3(0).toVar()
    const sparkleFade = float(1).sub(smoothstep(10, 60, eye)).mul(snowShare).mul(smoothstep(0.08, 0.26, frame.sunDirection.y)).toVar()
    If(sparkleFade.greaterThan(0.01), () => {
      const viewDir = normalize(cameraPosition.sub(p))
      const halfVec = normalize(viewDir.add(frame.sunDirection))
      const cell = floor(p.mul(14).add(viewDir.mul(0.6)))
      const h1 = fract(dot(cell, vec3(12.9898, 78.233, 37.719)).sin().mul(43758.5453))
      const h2 = fract(dot(cell, vec3(39.346, 11.135, 83.155)).sin().mul(28461.1234))
      const h3 = fract(dot(cell, vec3(73.156, 52.235, 9.151)).sin().mul(19341.7321))
      const facet = normalize(vec3(h1.sub(0.5), h2.mul(0.7).add(0.45), h3.sub(0.5)))
      const glint = smoothstep(0.58, 0.96, pow(max(dot(halfVec, facet), 0), 26))
      const sunFace = smoothstep(0.05, 0.45, dot(normal, frame.sunDirection))
      sparkle.assign(frame.sunColor.mul(glint.mul(sunFace).mul(sparkleFade).mul(float(1).sub(rutShade.mul(0.75))).mul(0.52)))
    })
    snowSparkleOut.assign(sparkle)

    // Snow keeps a little of the summer painting's strokes: all of it would read as dirty snow.
    const bakedShown = smoothstep(LOOK.strokesFrom, LOOK.strokesTo, eye).mul(LOOK.strokes).toVar()
    const baked = float(1).toVar()
    const strokeCell = p.xz.add(WORLD.size / 2).div(WORLD.size / STROKE_GRID).toVar()
    const strokeDx = dFdx(strokeCell).toVar()
    const strokeDy = dFdy(strokeCell).toVar()
    If(bakedShown.greaterThan(0), () => {
      const ratio = bakedStrokes(surfaces.strokes, strokeCell, strokeDx, strokeDy).sub(1).mul(float(1).sub(snow.mul(0.6))).add(1)
      baked.assign(mix(float(1), ratio, bakedShown))
    })
    const brushedFar = brushed.mul(baked)

    const wet = wetShare(frame, up).mul(float(1).sub(snow))
    wetGlossOut.assign(clamp(wet.mul(mix(0.38, 0.68, rockShare)).add(ice.mul(0.5)).add(rutShade.mul(snowShare).mul(0.16)), 0, 0.78))
    const rutTint = mix(vec3(0.66, 0.62, 0.56), vec3(0.72, 0.78, 0.88), snowShare)
    const tracked = mix(brushedFar, brushedFar.mul(rutTint), rutShade.mul(rutSoft).mul(0.55))
    const colour = wetColour(tracked, wet).mul(carUnderbodyShadow(frame)).toVar()
    cutTube(frame)
    return colour
  })()
  material.normalNode = toView(normalize(normalWorldGeometry.add(tiltOut)))
  material.aoNode = cavityOut.mul(0.5).add(0.5)
  material.surface.gloss = wetGlossOut
  // Snow and ice in shade turn blue-violet from the sky, a little more than the eye would see.
  material.surface.shade = mix(vec3(1), snowShadeTint(), iceOrSnowOut.mul(LOOK.snowShade))
  material.emissiveNode = carHeadlightPool(frame).add(snowSparkleOut)
  return { material, dispose: () => material.dispose() }
}

/** A painted ground texture as a ratio to its own mean colour, about 1, so a palette colour can carry its strokes; `d` the screen derivatives of `uv`. */
function paintedRatio(ground: DataArrayTexture, layer: PaintedGround, uv: Node<'vec2'>, d: PlaneGradient, over: PaintedGround = layer): Node<'vec3'> {
  const mean = PAINTED_GROUND[over].mean
  return texture(ground, uv).depth(int(PAINTED_GROUND[layer].layer)).grad(d.dx, d.dy).rgb.div(vec3(mean[0], mean[1], mean[2]))
}

/**
 * A painted ground on the plane `p` (world metres), `metres` a repeat, read
 * at its own scale and at a larger one turned 37 degrees, switching between
 * them in patches from `pick` (0 to 1), so the repeat never shows. Only the
 * scales `pick` shows are read; `d` the screen derivatives of `p`.
 */
function paintedPlane(ground: DataArrayTexture, layer: PaintedGround, p: Node<'vec2'>, d: PlaneGradient, metres: Node<'float'>, pick: Node<'float'>, over: PaintedGround = layer): Node<'vec3'> {
  const turn = (q: Node<'vec2'>): Node<'vec2'> => vec2(q.x.mul(0.799).sub(q.y.mul(0.602)), q.x.mul(0.602).add(q.y.mul(0.799)))
  const wideMetres = metres.mul(2.37)
  const share = smoothstep(0.42, 0.58, pick).toVar()
  const out = vec3(0).toVar()
  If(share.lessThan(1), () => {
    out.addAssign(paintedRatio(ground, layer, p.div(metres), { dx: d.dx.div(metres), dy: d.dy.div(metres) }, over).mul(float(1).sub(share)))
  })
  If(share.greaterThan(0), () => {
    const wide = paintedRatio(ground, layer, turn(p).div(wideMetres).add(0.31), { dx: turn(d.dx).div(wideMetres), dy: turn(d.dy).div(wideMetres) }, over)
    out.addAssign(wide.mul(share))
  })
  return out
}

/** The kit layer of the chosen variant, read as a ratio to its own mean. */
function variantRead(ground: DataArrayTexture, layers: readonly [PaintedGround, PaintedGround, PaintedGround], choice: VariantChoice): PaintRead {
  const [a, b, c] = layers.map((name) => PAINTED_GROUND[name])
  const pickOf = <T extends Node<'int'> | Node<'vec3'>>(first: T, middle: T, last: T): T =>
    select(choice.index.equal(int(0)), first, select(choice.index.equal(int(2)), last, middle)) as T
  const layer = pickOf<Node<'int'>>(int(a!.layer), int(b!.layer), int(c!.layer))
  const mean = pickOf<Node<'vec3'>>(vec3Of(a!.mean), vec3Of(b!.mean), vec3Of(c!.mean))
  return (uv, dx, dy) => texture(ground, uv).depth(layer).grad(dx, dy).rgb.div(mean)
}

/** Below this share an axis of the tri-planar read is left out; what it would add is under a thousandth. */
const TRIPLANAR_FLOOR = 0.001

/**
 * A painted ground laid in turned cells (`paintedCells`) along the three
 * axes and blended by the normal, for cliffs; axes the normal hardly faces
 * are not read. The steep blend keeps most of a face on one axis, so its
 * strokes stay crisp.
 */
function paintedTriplanar(read: PaintRead, p: Node<'vec3'>, d: WorldGradient, normal: Node<'vec3'>, metres: Node<'float'>): Node<'vec3'> {
  const w = pow(abs(normal), vec3(8))
  const weights = w.div(max(w.x.add(w.y).add(w.z), 1e-4)).toVar()
  const out = vec3(0).toVar()
  const axes: [Node<'float'>, (v: Node<'vec3'>) => Node<'vec2'>][] = [
    [weights.x, (v) => v.zy],
    [weights.y, (v) => v.xz],
    [weights.z, (v) => v.xy],
  ]
  for (const [share, pick] of axes) {
    If(share.greaterThan(TRIPLANAR_FLOOR), () => {
      out.addAssign(paintedCells(read, pick(p), { dx: pick(d.dx), dy: pick(d.dy) }, metres).mul(share))
    })
  }
  return out
}

/** The baked lightness ratio at stroke grid `cell`, about 1, exactly 1 outside the corridor's tiles; `dx`, `dy` its screen derivatives. */
function bakedStrokes(strokes: DataArrayTexture, cell: Node<'vec2'>, dx: Node<'vec2'>, dy: Node<'vec2'>): Node<'float'> {
  const tiles = uniformArray<'float'>([...STROKE_TILES], 'float')
  const column = clamp(floor(cell.x), 0, STROKE_GRID - 1)
  const row = clamp(floor(cell.y), 0, STROKE_GRID - 1)
  const layer = tiles.element(int(row.mul(STROKE_GRID).add(column)))
  const inside = step(0, cell.x).mul(step(0, cell.y)).mul(step(cell.x, STROKE_GRID)).mul(step(cell.y, STROKE_GRID)).mul(step(0, layer))
  const byte = texture(strokes, cell.sub(vec2(column, row))).depth(int(max(layer, 0))).grad(dx, dy).r.mul(255)
  return mix(float(1), byte.sub(STROKE_RATIO.centre).div(STROKE_RATIO.perUnit).add(1), inside)
}

/** A painted ratio with only `share` of its hue changes kept and all of its lightness. */
function fewerHues(ratio: Node<'vec3'>, share: Node<'float'>): Node<'vec3'> {
  const grey = dot(ratio, vec3(0.2126, 0.7152, 0.0722))
  return mix(vec3(grey), ratio, share)
}

/** `colours.snowShade` over `colours.snow`, scaled to luminance 1: the hue snow's shade turns toward. */
function snowShadeTint(): Node<'vec3'> {
  const ratio = COLOURS.snowShade.div(max(COLOURS.snow, vec3(1e-4)))
  return ratio.div(max(dot(ratio, vec3(0.2126, 0.7152, 0.0722)), 1e-4))
}

function vec3Of(c: readonly [number, number, number]): Node<'vec3'> {
  return vec3(c[0], c[1], c[2])
}

function linear(hex: number): Node<'vec3'> {
  const c = new Color(hex)
  return vec3(c.r, c.g, c.b)
}

function toView(normal: Node<'vec3'>): Node<'vec3'> {
  return normalize(cameraViewMatrix.mul(vec4(normal, 0)).xyz)
}

/** Discards the fragment when it lies inside the arch along a run of the tube cut. */
function cutTube(frame: FrameUniforms): void {
  const p = positionWorld
  // One loop per run, unrolled here: nested TSL loops both name their counter `i`, so the inner one would hide the run.
  for (let run = 0; run < TUBE_CUT_RUNS; run++) {
    const sphere = frame.tubeCutSpheres.element(run)
    const from = p.sub(sphere.xyz)
    If(sphere.w.greaterThan(0).and(dot(from, from).lessThan(sphere.w.mul(sphere.w))), () => {
      Loop(TUBE_CUT_POINTS - 1, ({ i }) => {
        const k = i.add(run * TUBE_CUT_POINTS)
        const a = frame.tubeCutPoints.element(k)
        const b = frame.tubeCutPoints.element(k.add(1))
        const ab = b.xz.sub(a.xz)
        const t = clamp(dot(p.xz.sub(a.xz), ab).div(max(dot(ab, ab), 1e-4)), 0, 1)
        const u = length(p.xz.sub(a.xz).sub(ab.mul(t)))
        const v = p.y.sub(mix(a.y, b.y, t))
        const over = max(v.sub(TUBE.springline), 0)
        Discard(v.greaterThan(TUBE_CUT_FLOOR).and(u.mul(u).add(over.mul(over)).lessThan(TUBE_CUT_HALF * TUBE_CUT_HALF)))
      })
    })
  }
}
