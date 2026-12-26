# Style

Bernina uses a **Crisp Atmospheric Painterly** art direction on real Swiss Alps
geography: **painted ground paired with realistic sky, clouds, light, mist, and
water**, sitting in the sweet spot of **Ghost of Tsushima**, **Studio Ghibli**,
and **Giovanni Segantini**.

- **Painted land, never blurry:** Keep subtle directional brushwork on meadows,
  snowfields, and distant slopes so broad terrain reads as lush, cohesive
  colour fields rather than noisy tiled textures, while keeping near and
  midground silhouettes razor-sharp (no blurry Kuwahara mush).
- **Realistic, dramatic Alpine atmosphere:** Towering sculpted volumetric
  cumulus and wind-sheared summit clouds, high-altitude altocumulus and cirrus,
  height-layered drifting valley and lake mist, deep cool blue-violet shadows
  against warm sunlight, crisp specular highlights, and restrained HDR bloom on
  real light sources only.
- **Crisp, crafted heroes:** The red Bernina Express (`#c8102e`, the strongest
  chromatic anchor in every frame), the golden eagle, stone viaducts, craggy
  Alpine rock faces, and shoreline water stay sharp and richly detailed.
- **Real places stay recognisable:** Reference photos win on what a place
  contains; this style wins on how light, colour, and atmosphere present it.

The architecture rules in `AGENTS.md` and the asset budgets always win.

## References

| Folder or file | Use it for |
|---|---|
| `assets/reference/lagobianco/` | Lago Bianco shore: granite whalebacks, boulder shores, dry grass, flowers |
| `assets/reference/bridges/` | Stone arch viaducts of the line (sources in `SOURCES.md`) |
| `assets/reference/landmarks/` | Ospizio Bernina, Alp Grüm, San Vittore and the piazza, Madonna di Tirano, St. Moritz station (sources in `SOURCES.md`) |
| `assets/reference/towns/` | Cadera, Poschiavo, Brusio houses and layout, when present |
| `scene-day.jpeg`, `scene-night.jpeg` | Early mood images only: colour balance and the night's blue. Not geography, not shapes |

The `assets/reference/` folder is git-ignored because some images are
third-party. Work from this file if it is missing.

## Cozy near the camera

Near the camera the world is cozy: soft, rounded and bound together, like
a hand-painted mountain stream. The first 50 m follow the rules below; from
there to about 150 m they fade into the look of the rest of this file, and
far views are unchanged. Phones get the same rules with less density.

- **No hard seams.** Nothing meets the ground with a clean cut. Grass tufts
  grow around the base of every boulder, tree, house wall and fence post,
  over the lip of every shore and river bank, and on top of low rocks, so
  no join between two surfaces shows.
- **Grass as a mass.** Alpine grass stands 15 to 40 cm in meadows, with
  taller clumps of 50 to 70 cm, and is shorter on grazed pasture and high
  scree. Each blade takes the ground's light, so the meadow reads as one
  lit surface with no dark speckle. Blades are dark at the base and a
  bright, warm yellow-green at the tips. Small white flowers stand on thin
  stems above the grass in loose patches. Wind moves the grass in slow,
  broad waves that roll across the meadow, never as a per-blade jitter.
- **Trees as one soft form.** Crowns keep a detailed silhouette, but are
  shaded as one rounded volume. Seen against the sun, the leaves at the
  edge glow warm yellow where the light passes through them.
- **Rocks rounded and varied.** Boulders are pale and rounded, with a soft
  painted surface, and vary in size (pebbles to boulders), shape and
  proportion; no two neighbours are the same. Moss or grass caps and
  skirts tie them into the ground. River stones cluster where the water is
  fast and at the outside of bends and are rare in calm reaches. Scree
  reads as broken stone, not as smooth sand.
- **Water clear and lively.** Shallows are clear teal over a pale stony
  bed. Foam is bright, soft and white, in rounded clumps at drops, around
  stones and along fast water, never long smeared streaks. Fine spray and a
  soft mist rise at rapids and falls, drift with the flow and fade with
  distance. Grass hangs over the bank; there is no straight cut or dark
  strip where water meets land.
- **Warm light, cool shade.** Bright warm yellow-greens in the sun, light
  and slightly cool shade, blue haze on far slopes.

## Light and colour

- Toon shading: a lit colour, a shade colour and a soft band between them.
  Shade is slightly cool and keeps the ground's colour, light is warm. Never
  pure black, even at night. Fog takes the colour of the hour: warm at golden
  hour, grey-white by day, blue only at night.
- Strong aerial perspective: far ridges turn pale blue and flatten toward
  silhouettes. Haze is part of the look, not fog that hides things.
- Golden hour and alpenglow are the showpieces: warm light on peaks, cool blue
  valleys.
- Night is deep blue and teal and every shape stays readable. Stars, a faint
  Milky Way and the moon light the sky. Warm windows and the train's windows
  are the main contrast.
- The palette lives in `app/engine/palette.ts`. Use it; do not invent colours
  in a shader.

## Ground and rock

- Terrain reads as painted, with colour variation in large soft patches:
  meadow, dry golden grass, scree, rock, snow. No hard-edged patches, no
  repeating pattern, no drawn lines such as cracks or strata grids.
- Rock has volume. Boulders, outcrops and glacier-polished whalebacks are real
  meshes with clear silhouettes and flat fracture faces, never flat decals.
  They gather on ridges, gully sides, below cliffs and along lake shores;
  flat pasture stays mostly clean.
- Snow has a clear, irregular edge against rock.

## Water

- Lago Bianco is milky turquoise, paler toward the far end, with a thin broken
  foam line, boulder shores and rocks half under the surface.
- Other lakes are deeper blue-green. Rivers are lighter ribbons.

## Vegetation

- Every tree and shrub is generated in code. No kit trees.
- Soft and painterly, never faceted: crowns and shrubs are clusters of small
  leaf or needle cards with soft, cloud-like shading from the crown's centre,
  a light rim toward the sun and darker insides.
- Spruce: tall, narrow, drooping tiers, dark blue-green. Larch: open, airy,
  soft irregular tufts, light yellow-green, gold in autumn, almost bare in
  winter. Stone pine: rounded, irregular, often wind-bent near the treeline.
- Shrubs (green alder, mountain pine, juniper) around the treeline.
- Forests have gaps and edges, not an even carpet. Snow sits on branches in
  winter.
- Grass near the camera is dense and slim, like Breath of the Wild, dark at
  the base and light at the tips, moving with the wind; the painted ground
  carries the look farther away.
- Flowers are small dots in loose patches, visible up close only; near the
  camera white flowers stand on thin stems (see "Cozy near the camera").

## Buildings

- Generated in code in the local styles. Engadin: thick white or ochre
  plastered stone, small deep windows, sgraffito, arched barn doors, shallow
  roofs. Valposchiavo and Brusio: grey stone walls, stone slab roofs, dense
  rows, wooden balconies. Timber hay barns in meadows, a bell tower in each
  village.
- Every building sits on its real OpenStreetMap footprint. None overlap.

## Sky

- Painterly cumulus with soft volume, building over high summits in the
  afternoon. High thin clouds are soft, gently curved wisps.
- Valley fog lies as a white layer seen from above.

## Trains, roads and machines

- The trains are the Rhaetian Railway's red Stadler Allegra units (regional
  trains) and the Bernina Express with its panorama coaches, true to their
  real shapes, livery and proportions. The red train is always the
  strongest red in the frame.
- Cars, the yellow PostBus, cable car cabins and paragliders get careful
  shape design, glass with sky reflection and moving parts. Every model
  should look good up close.

## Weather

- Rain is mostly light to moderate showers: thin, see-through streaks and a
  soft haze. Storms are darker, with lightning and rain curtains over the
  distant valleys, but the view in front of the camera stays readable.
- Water moves at real speeds: calm, slow ripples on sheltered lakes, chop
  only in storms.

## Interface

- Minimal and calm, Bernina red #c8102e as the accent. On phones the scene
  comes first: few buttons, the rest in a sheet.
- One spacing scale, one radius set, one type scale and one icon family;
  pixel-perfect alignment everywhere.
- The loading screen is a 1920s Rhaetian Railway poster scene.

## Life and motion

- Wind you can see: gusts roll across meadows as visible waves of lighter
  grass, and trees in the same gust sway together. Wind strength follows the
  weather.
- Light you can see: soft light shafts through valley gaps and between peaks
  at golden hour and after rain, and a warm glowing rim on backlit trees,
  clouds and ridges.
- Local signs of life: sgraffito patterns on Engadin houses, flower boxes
  with red geraniums, a Swiss or Graubunden flag here and there, wood stacks
  against walls, washing lines, benches at viewpoints, fences on pastures.

## Outlines and effects

- Dark outlines only on the train and animals.
- High quality: upscaled with TAAU, cascaded sun shadows, GTAO, colour grade, light bloom, and subtle vignette.
- Ultra quality: full resolution scale with TRAA, extended shadow reach, and filmic tone mapping. Shadows fall into the shade colour, never black.
- No visible grain or noise on any quality level.
