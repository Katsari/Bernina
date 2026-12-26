/**
 * Tuning values of the gouache surfaces (the lighting model, foliage,
 * terrain, buildings, water), read by `materials/`. Owned by the surfaces
 * worker; the live tuning panel edits them. Plain data.
 *
 * One key per line, as `server/utils/look-source.ts` reads and saves them.
 * Each comment gives the unit and the panel slider's ends ("Range a to b.").
 * A colour is a display sRGB '#rrggbb' string, chosen inside its
 * `palette.ts` rule (`SURFACE_COLOUR_RULES`, checked by
 * `scripts/tests/painterly-surfaces.test.ts`).
 *
 * Most values are read every frame, so an edit shows at once. A few shape
 * geometry or texture scales when a material or mesh is built and need a
 * reload; their comments say "Read at build".
 */
export const SURFACES_LOOK = {
  /** The gouache lighting model (`materials/nodes/lib/gouache-light.ts`). */
  light: {
    /** How far the sun wraps past the terminator, share of a quarter turn. Range 0 to 1. */
    wrap: 0.12,
    /** Power on the lit share before the bands: above 1 darkens slopes turned from the sun faster, so the land reads as form under a high sun. Range 1 to 3. */
    modelling: 1.62,
    /** How far the light that models the land leans from a high sun toward the horizon, so slopes turned away read darker; shadows keep the true sun. Range 0 to 0.7. */
    sideLight: 0.55,
    /** Value bands the lit side falls into. Range 2 to 4. */
    bands: 3,
    /** Width of the soft step between two bands, share of a band. Range 0.02 to 0.5. */
    bandSoftness: 0.26,
    /** How much of the banded light replaces the smooth light. Range 0 to 1. */
    bandMix: 0.14,
    /** Lit share (0 shade to 1 full sun) at the middle of the terminator band. Range 0.05 to 0.6. */
    terminatorAt: 0.22,
    /** Half width of the terminator band, in lit share. Range 0.05 to 0.4. */
    terminatorWidth: 0.16,
    /** Extra saturation in the terminator band, 0 none to 1 double. Range 0 to 1. */
    terminatorSaturation: 0.42,
    /** Warmth of the terminator band: red up and blue down by this share. Range 0 to 0.3. */
    terminatorWarmth: 0.12,
    /** How far shadow and ambient turn toward `paintShadowTint`. Range 0 to 1. */
    shadowTint: 0.85,
    /** Hue dark surfaces such as forest take in shade instead of the shade tint, so their shadow reads deep blue-green. */
    darkShade: '#3a8f8c',
    /** Share of that hue on the darkest surfaces. Range 0 to 1. */
    darkShadeShare: 0.6,
    /** Share of the sun bounced into shade, so a shadow keeps its colour. Range 0 to 0.2. */
    bounce: 0.05,
    /** Strength of the sky's rim on silhouettes. Range 0 to 1. */
    rim: 0.3,
    /** Power on 1 - cos(view angle): higher keeps the rim thinner. Range 1 to 8. */
    rimPower: 3.5,
    /** How far the rim turns from the surface colour toward the sky's. Range 0 to 1. */
    rimSky: 0.4,
    /** Strength of sunlight through thin surfaces seen against the sun. Range 0 to 2. */
    back: 1.5,
    /** Power on the view's alignment with the sun: higher keeps the glow round the sun. Range 1 to 16. */
    backPower: 3,
    /** Strength of the soft painted highlight on glossy surfaces. Range 0 to 1. */
    gloss: 0.55,
    /** Cosine of the half angle where the highlight starts. Range 0.8 to 0.99. */
    glossFrom: 0.9,
    /** Cosine of the half angle where the highlight is full. Range 0.9 to 1. */
    glossFull: 0.995,
    /** AO turns the colour toward the surface's own hue, 0 grey to 1 fully the hue. Range 0 to 1. */
    occlusionHue: 0.8,
  },

  /** Trees, shrubs and grass (`foliage/`, `materials/nodes/foliage-*.ts`). */
  foliage: {
    /** How far leaf and needle normals turn toward the crown's ellipsoid, 0 their own to 1 one smooth ball. Read at build. Range 0 to 1. */
    crownRoundness: 0.75,
    /** How far conifer and larch leaves turn toward their painted mass colour, and a clump picture's mean toward its tree's palette colour. Range 0 to 1. */
    massPull: 0.85,
    /** How far a clump card's normal turns toward its corners, so each clump shades as a soft ball. Range 0 to 1.5. */
    clumpBulge: 0.6,
    /** How far in from a foliage mass's outline its brush strokes bite, as the cosine between the view and the mass's surface. Range 0 to 0.8. */
    massBite: 0.85,
    /** Value range of the leaf dabs inside a foliage mass, either side of 1. Range 0 to 0.3. */
    massDabs: 0.28,
    /** Metres per tile of the noise the forest's value fields come from; the patches are about a quarter of it. Range 200 to 4000. */
    fieldMetres: 1000,
    /** Brightness range of those fields, either side of 1. Range 0 to 0.25. */
    fieldValue: 0.16,
    /** How far the near grass turns toward the painted meadow of the ground. Range 0 to 1. */
    grassPull: 0.88,
  },

  /** The far forest drawn as one mass of tree tops (`materials/nodes/canopy-shell.ts`). */
  canopyShell: {
    /** How strongly the painted treetops show over the mass colour, 0 flat to 1 as painted. Range 0 to 1.5. */
    paint: 0.75,
    /** How much of the painted treetops' own hue is kept, 0 lightness only to 1 all of it. Range 0 to 1. */
    paintHue: 0.3,
    /** Metres one repeat of the painted treetops covers. Read at build. Range 20 to 150. */
    paintMetres: 48,
    /** Brightness spread between single crowns, either side of 1. Range 0 to 0.3. */
    crownValue: 0.26,
    /** Brightness of the gaps between crowns and of each crown's rim, against its top. Range 0.2 to 1. */
    gapValue: 0.28,
    /** How far those gaps turn blue-green, the deep cool shade inside a forest. Range 0 to 1. */
    gapCool: 0.85,
    /** Share of the sun passing through the crowns seen against it. Range 0 to 1. */
    translucency: 0.68,
  },

  /** Boulders, shore stones and whalebacks (`materials/nodes/foliage.ts`). */
  rock: {
    /** Facets per axis the normal snaps to: higher gives more, smaller planes. Range 0.8 to 2.5. */
    facets: 1.2,
    /** How far the normal turns to its facet, 0 smooth to 1 hard planes. Range 0 to 1. */
    planes: 0.7,
    /** Metres across a lichen patch. Read at build. Range 0.5 to 4. */
    lichenMetres: 1.6,
    /** Opacity of the lichen crust over the stone. Range 0 to 1. */
    lichen: 0.75,
    /** How far each rock's own stone colour turns toward `colours.rock`. Range 0 to 1. */
    palettePull: 0.5,
    /** Metres across the big planes a steep cliff is cut into. Read at build. Range 20 to 80. */
    planeMetres: 50,
    /** Metres across the smaller planes inside them, seen within 150 m. Read at build. Range 3 to 15. */
    planeFineMetres: 9,
    /** How far a plane turns from the true slope, as a share of the largest turn the terrain allows. Range 0 to 1. */
    planeBend: 0.48,
    /** Share of `planeBend` left on a smooth face; ridges and gullies keep all of it. Range 0 to 1. */
    planeBendSmooth: 0.3,
    /** How dark the cracks between planes are, as lost light. Range 0 to 1. */
    crack: 0.14,
    /** Brightness of up-facing ledges over the wall. Range 1 to 1.5. */
    ledgeValue: 1.32,
    /** How far ledges warm toward the lichen's ochre. Range 0 to 0.6. */
    ledgeWarmth: 0.18,
    /** Share of a ledge under snow above the snow line, grass and lichen below it. Range 0 to 1. */
    ledgeCover: 0.6,
    /** Elevation where grass on ledges gives way to lichen, metres. Range 1800 to 2900. */
    ledgeGrassTo: 2450,
    /** Brightness of overhangs and gully walls against the wall. Range 0.4 to 1. */
    overhangValue: 0.6,
    /** How far overhangs and gully walls turn blue. Range 0 to 0.2. */
    overhangCool: 0.14,
    /** Metres across one band of strata. Range 10 to 80. */
    strataMetres: 40,
    /** Brightness step between the three strata tones, either side of the middle. Range 0 to 0.15. */
    strataTone: 0.05,
    /** How strongly the painted rock kit's strokes show on terrain rock near the eye, over `terrain.groundPaint`. Range 0 to 1.5. */
    strokes: 0.78,
    /** Metres from the eye where the rock strokes start to fade; past it a face reads by its planes, and the strokes would curl along its contours. Range 50 to 600. */
    strokesFrom: 350,
    /** Metres from the eye where the rock strokes are gone. Range 100 to 1000. */
    strokesTo: 950,
  },

  /** The palette warming south along the line (`materials/nodes/lib/south.ts`). */
  south: {
    /** Latitude where the warming starts, below the Bernina pass, degrees north. Read at build. Range 46.2 to 46.5. */
    warmFromLat: 46.4,
    /** Latitude where it is full, round Poschiavo, degrees north. Read at build. Range 46.2 to 46.5. */
    warmFullLat: 46.3,
    /** How far meadows turn toward the dry, warm turf in the south. Range 0 to 1. */
    meadowDry: 0.55,
    /** How far meadows and bare ground take the south's ochre. Range 0 to 1. */
    ochre: 0.35,
    /** How far rock warms toward the lichen's ochre in the south. Range 0 to 0.5. */
    rockWarmth: 0.15,
  },

  /** The ground (`materials/nodes/terrain.ts`). */
  terrain: {
    /** Brightness range of the colour fields about 400 metres across, either side of 1. Range 0 to 0.25. */
    fieldBroad: 0.08,
    /** Brightness range of the colour fields about 90 metres across. Range 0 to 0.25. */
    fieldMid: 0.06,
    /** Brightness range of the smallest colour patches. Range 0 to 0.25. */
    fieldSmall: 0.05,
    /** Metres across the smallest colour patches. Read at build. Range 4 to 16. */
    patchMetres: 8,
    /** Metres from the eye where small relief (rock ledges, snow drifts, the fine brush) starts to fade, as a painter loses detail with distance. Range 50 to 1000. */
    detailFrom: 180,
    /** Metres from the eye where small relief is gone. Range 200 to 4000. */
    detailTo: 900,
    /** Share of bare rock faces open to the sky covered by ochre lichen patches. Range 0 to 0.6. */
    lichen: 0.3,
    /** Metres across a lichen patch. Read at build. Range 1 to 10. */
    lichenMetres: 3,
    /** How far snow's shade turns toward `colours.snowShade`. Range 0 to 1. */
    snowShade: 0.95,
    /** How strongly the painted kit textures show their strokes over the ground's colour, 0 flat to 1 as painted. Range 0 to 1.5. */
    groundPaint: 1,
    /** Metres one repeat of the painted meadow covers. Range 4 to 40. */
    meadowMetres: 14,
    /** Metres one repeat of the painted scree covers. Range 3 to 30. */
    screeMetres: 9,
    /** Metres one repeat of the painted rock covers, on each of its three planes. Range 6 to 60. */
    rockMetres: 22,
    /** Metres from the eye where the painted rock's strokes start to fade into the flat colour of its variant. Range 100 to 2000. */
    rockPaintFrom: 250,
    /** Metres from the eye where only that flat colour is left. Range 300 to 4000. */
    rockPaintTo: 900,
    /** Metres one repeat of the painted snow covers. Range 6 to 60. */
    snowMetres: 18,
    /** Metres one repeat of the painted treetops covers on far forest floor. Range 20 to 150. */
    forestTopMetres: 55,
    /** Metres from the eye where forest floor starts to read as treetops. Range 100 to 2000. */
    forestTopFrom: 250,
    /** Metres from the eye where forest floor is all treetops. Range 300 to 4000. */
    forestTopTo: 900,
    /** How far snow on slopes takes the wind-shaped snow texture. Range 0 to 1. */
    snowWind: 0.7,
    /** How far snow on faces turned from the sun takes the wind-shaped snow texture. Range 0 to 1. */
    snowAway: 0.8,
    /** How far snow turned from the sun, and in the peaks' shadow, takes its shade colour in its own paint. Range 0 to 1. */
    snowForm: 0.88,
    /** How far the corridor's baked stroke painting shows on far ground, 0 none to 1 as baked. Range 0 to 1.5. */
    strokes: 0.28,
    /** Metres from the eye where the baked strokes start to show. Range 100 to 2000. */
    strokesFrom: 450,
    /** Metres from the eye where they show in full. Range 300 to 4000. */
    strokesTo: 1100,
    /** Elevation where flowers start, metres. Range 1000 to 2500. */
    flowerFrom: 1600,
    /** Elevation where flowers end, metres. Range 2000 to 3200. */
    flowerTo: 2700,
    /** Size of the far brush strokes over the near ones. Read at build. Range 4 to 16. */
    farBrush: 6,
    /** Width of the long strokes laid down the fall line over meadows and along land-cover edges, metres. Range 1 to 20. */
    fieldStrokeWidth: 3.5,
    /** Length of those strokes, metres. Range 10 to 120. */
    fieldStrokeLength: 28,
    /** How far those strokes lighten or darken a meadow, share of its colour. Range 0 to 0.1. */
    fieldStroke: 0.025,
    /** Lightness step between the meadow's calm fields, either side of the middle tone. Range 0 to 0.15. */
    fieldTone: 0.07,
    /** How far the strokes break the edges of fields and land cover, in the cover's own units. Range 0 to 0.4. */
    edgeStroke: 0.14,
    /** Extra half width of the soft step between land covers (rock, loose stone, dry grass and turf) far off, in cover share, so far patches meet in broken gradients, not hard outlines. Range 0 to 0.4. */
    edgeSoftFar: 0.28,
    /** Metres from the eye where land cover edges start to widen. Range 100 to 3000. */
    edgeSoftFrom: 220,
    /** Metres from the eye where they are widest. Range 500 to 8000. */
    edgeSoftTo: 3000,
    /** Metres from the eye where the painted ground textures start to calm toward flat colour. Range 20 to 300. */
    paintCalmFrom: 110,
    /** Metres from the eye where they are fully calmed. Range 100 to 2000. */
    paintCalmTo: 700,
    /** Share of a painted texture's strokes left when fully calmed; at 0 the far textures are not read at all. Range 0 to 1. */
    paintCalmShare: 0.18,
    /** Share of a painted meadow texture's hue changes kept: below 1 keeps its strokes but drops the ochre blotches. Range 0 to 1. */
    meadowHue: 0.22,
  },

  /** The brush texture fixed to the world on ground, rock and walls (`materials/nodes/lib/brush.ts`). */
  brush: {
    /** Width of one stroke, metres. Range 0.2 to 3. */
    strokeWidth: 0.32,
    /** Length of one stroke, metres. Range 1 to 20. */
    strokeLength: 1.8,
    /** How far a stroke lightens or darkens the paint, share of its colour. Range 0 to 0.25. */
    colour: 0.045,
    /** How far a stroke tilts the normal. Range 0 to 0.6. */
    normal: 0.12,
    /** Steepness (largest horizontal part of the normal) past which strokes follow the rock layers. Range 0.5 to 0.95. */
    cliffFrom: 0.78,
  },

  /** Lakes and rivers (`materials/nodes/water.ts`). */
  water: {
    /** Width of the strokes that break the mirror inside a gust patch near the eye, metres. Range 0.2 to 4. */
    strokeWidth: 0.85,
    /** Length of those strokes, metres. Range 1 to 60. */
    strokeLength: 6.5,
    /** How far those strokes break the mirrored sky, 0 smooth to 1. Range 0 to 1. */
    reflectionBreak: 0.55,
    /** Share of the mirror a gust patch loses, so it shows as a flat shape on the calm water. Range 0 to 1. */
    gustDim: 0.1,
    /** How far up the sky a gust patch mirrors, added to the mirrored ray's height. Range 0 to 0.6. */
    gustSky: 0.12,
    /** Metres across a glitter dab on the sun's path near the eye; far dabs are six times larger. Range 0.1 to 2. */
    glitterSize: 0.35,
    /** Share of the sky a still lake mirrors face on, on top of Fresnel. Range 0 to 0.4. */
    mirrorFloor: 0.06,
    /** Strength of the sparkles on the sun's path, linear. Range 0 to 6. */
    sparkle: 3.4,
    /** Cosine past which a stroke's mirrored ray counts as on the sun's path. Range 0.9 to 0.999. */
    sparklePath: 0.985,
    /** How much lighter the water reads over its last metres of shallows. Range 0 to 0.6. */
    shallowLift: 0.34,
    /** Width of the soft edge of foam, share of its pattern. Range 0.05 to 0.6. */
    foamSoftness: 0.3,
    /** How far a glacial river turns toward the milky lake colour, 0 its own teal to 1 milky. Range 0 to 1. */
    riverMilk: 0.1,
    /** Share of the mirrored sky a running river keeps against a still lake's. Range 0 to 1. */
    riverMirror: 0.1,
    /** How much lighter a river reads in its shallows; lower than a lake's, since a river is shallow nearly everywhere. Range 0 to 0.6. */
    riverShallowLift: 0.06,
    /** Share of a frozen lake swept clear of snow by the wind, showing grey-blue ice. Range 0 to 0.6. */
    iceSwept: 0.15,
    /** Share of the sky that swept ice mirrors. Range 0 to 0.5. */
    iceMirror: 0.12,
    /** Width of the shelf ice along each bank of a winter river, as a share of its half width; slim streams freeze over. Range 0 to 1. */
    iceShelf: 0.45,
  },

  /** Houses, landmarks and props (`materials/nodes/houses.ts`, `buildings.ts`). */
  buildings: {
    /** Metres across the soft colour patches on walls and roofs. Range 1 to 20. */
    patchMetres: 3.5,
    /** Brightness range of those patches, either side of the wall's colour. Range 0 to 0.2. */
    plasterVariation: 0.12,
    /** How far plaster colours turn toward `colours.wallPlaster`, keeping their lightness. Range 0 to 1. */
    plasterPull: 0.55,
    /** How far roof colours turn toward slate or terracotta. Range 0 to 1. */
    roofPull: 0.6,
    /** Darkening of every other course of a roof, its second tone. Range 0 to 0.2. */
    roofSecondTone: 0.11,
    /** Strength of a lit window's warm glow at full night, linear. Range 1 to 5. */
    windowGlow: 2.4,
  },

  /** The trains (`materials/nodes/train.ts`). */
  train: {
    /** Soft highlight on the painted panels, 0 matte to 1. Range 0 to 1. */
    paintGloss: 0.45,
  },

  /** The golden eagle (`materials/nodes/bird.ts`). */
  eagle: {
    /** Sunlight through the thin vanes of the flight feathers. Range 0 to 1. */
    featherTranslucency: 0.8,
  },

  /** Surface colours, display sRGB. Each one's rule is in `SURFACE_COLOUR_RULES`. */
  colours: {
    /** The livery of the Bernina trains, the most saturated colour in any frame. */
    trainRed: '#983430',
    /** Lush summer turf. */
    meadow: '#86a454',
    /** Drier, warmer turf: south-facing slopes and the valleys toward Tirano. */
    meadowDry: '#8aa05c',
    /** Spruce, the dark mass of the forest. */
    conifer: '#47603f',
    /** Swiss stone pine, darker still. */
    coniferDeep: '#364f3b',
    /** Larch in summer, a lighter green. */
    larchSummer: '#576b41',
    /** Larch gold in autumn. */
    larchGold: '#b48b39',
    /** Chestnut, ash and birch woods seen as one mass, toward Poschiavo and Tirano. */
    broadleaf: '#557046',
    /** The same woods in autumn, a warm russet gold. */
    broadleafAutumn: '#a27a3e',
    /** Granite and gneiss. */
    rock: '#939387',
    /** Scree and loose stone. */
    scree: '#848d89',
    /** Warm ochre lichen on granite and gneiss. */
    lichen: '#a17f56',
    /** Snow in sun: a warm white, as a painter keeps lit snow against its blue shade. */
    snow: '#f5f1e9',
    /** The colour snow's shade turns toward: blue-violet from the sky. */
    snowShade: '#b1c1e0',
    /** Glacier ice in crevasses and ice faces. */
    glacierIce: '#9adad5',
    /** Slate and stone slab roofs. */
    roofSlate: '#919488',
    /** Clay tile roofs. */
    roofTerracotta: '#a77759',
    /** Lime plaster walls. */
    wallPlaster: '#c5b693',
    /** Rivers, deep teal. */
    river: '#2d4e58',
    /** Asphalt, a dark blue-grey: light and snow lift it on screen. */
    road: '#5a6168',
    /** Lago Bianco: milky pale green-blue from glacial flour. */
    lakeMilky: '#48aab0',
    /** The darker lakes (Lej Nair, Lago Nero, the Engadin lakes in shade): deep green to near black. */
    lakeDark: '#2d423b',
    /** Lake ice the wind has swept clear of snow: grey-blue. */
    lakeIce: '#bccad6',
    /** Ochre of the south's dry ground, toward Poschiavo and Tirano. */
    southOchre: '#888f4f',
    /** Dormant turf in winter where the wind has blown the snow away: tawny. */
    meadowWinter: '#8f8160',
    /** Bare larch and broadleaf woods in winter seen from afar: a light grey of twigs, never brown; snow lies on their branches. */
    bareWinter: '#a49d9a',
    /** Snow lying on the tops of crowns and shelves: a warm white. */
    snowCap: '#f4efe6',
  },
}

export type SurfaceColour = keyof typeof SURFACES_LOOK.colours

/**
 * The `palette.ts` rule each surface colour must fall in: a `SURFACES` key
 * or `TRAIN_RED`, or null where the palette has none and only the chroma
 * ceiling and the darkest shadow apply.
 */
export const SURFACE_COLOUR_RULES: Record<SurfaceColour, string | null> = {
  trainRed: 'TRAIN_RED',
  meadow: 'meadowLit',
  meadowDry: 'meadowLit',
  conifer: 'forestLit',
  coniferDeep: 'forestShade',
  larchSummer: 'forestLit',
  larchGold: null,
  broadleaf: 'forestLit',
  broadleafAutumn: null,
  rock: 'rock',
  scree: 'rock',
  lichen: null,
  snow: 'snowLit',
  snowShade: 'snowShade',
  glacierIce: 'glacierIce',
  roofSlate: 'roofSlate',
  roofTerracotta: 'roofTerracotta',
  wallPlaster: 'wallPlaster',
  river: 'river',
  road: 'road',
  lakeMilky: null,
  lakeDark: null,
  lakeIce: null,
  southOchre: 'meadowLit',
  meadowWinter: null,
  bareWinter: null,
  snowCap: null,
}
