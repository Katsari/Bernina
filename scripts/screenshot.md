# How renders are taken

## Command

```
npm run shots -- <preset> [--time=noon] [--weather=clear] [--cam=fly|train|ride|cinematic]
                          [--theme=dark|light|both] [--step=step4] [--shot=1]
                          [--debug] [--size=1600x900] [--no-png] [--reload]
                          [--frames=3] [--uncapped] [--device=pixel7] [--scale=0.667]
npm run sheet -- <folder> [--out=file] [--tile=400] [--cols=4]
```

## Contact sheets, motion captures and clean shots

- `npm run shots -- --sheet=review` renders the review sheet in one run:
  the start and the five review places (`scripts/lib/sheet-spec.ts`), each
  at noon, golden hour and night in clear weather and at noon in rain and
  in snow, 30 frames. Each frame has its own time and weather, so one
  loaded world is moved from frame to frame. The frames land in
  `renders/sheet/` as `NN-place-time-weather.png` and are tiled into
  `renders/sheet/sheet.png`, a row per place. `--sheet=` also takes a JSON
  file: `{ "frames": [{ "preset", "time", "weather", "pose"?, "cam"? }] }`,
  or `{ "poses": [...], "moods": [{ "time", "weather" }] }`.
- `npm run shots -- --motion=train,fly` records 20 s (`--seconds=`) of
  play: `train` on the chase camera behind a train at the start, `fly`
  cruising on from Poschiavo. `--record=frames` (the default) writes PNGs
  at `--fps=10` into `renders/motion/motion-<kind>-<time>-<weather>/`;
  `--record=video` writes a WebM, trimmed to the take with ffmpeg.
  `--time=` and `--weather=` take the first value given.
- `--no-hud` hides everything drawn over the canvas, for clean shots.

## Cheap renders (step 12 on)

The render checks rest on four flags and one script.

- `--size=WxH` sets the viewport, for example `--size=800x450` while
  iterating. The default is 1600 by 900.
- `--device=pixel7` renders in Playwright's Pixel 7 on its side, 839 by 412
  with touch and a pixel ratio of 2.625, so the engine uses its phone
  settings. The file name ends in `-pixel7`. `--scale=0.667` pins the render
  scale; at the 1.5 pixel ratio cap that draws what a 1.0 cap drew.
- `--no-png` writes the JSON and skips the screenshot. Use it for anything
  that is a number: draw calls, triangles, frame times, first-frame bytes.
  `--skip-existing` then looks at the JSON instead of the PNG.
- `--frames=3` times 3 s of frames after the shot and writes `frames` into
  the JSON: frame count, mean frame, longest frame and longest
  `renderer.render`, in ms. Headless Chromium on a GPU presents at 60 Hz, so
  every frame under budget reads 16.7 ms. `--uncapped` turns vsync off, and
  the mean is then what a frame really costs. The longest frame is only
  meaningful with vsync on: uncapped, the CPU queues frames faster than the
  GPU draws them and the driver blocks it now and then.
- `--measure=120` reads `__engine.measure(120)` after each shot and writes
  `gpu` into the JSON: the tier, the drawing buffer size, the mean frame and
  the GPU ms of every render graph pass, from timestamp queries.
- `npm run sheet -- step12` tiles every PNG in `renders/step12/` into
  `renders/step12/sheet.png`, each labelled with its file name, with
  ImageMagick's `montage`. The folder can be a path or a name under
  `renders/`; `--out=` writes the sheet elsewhere. Open the sheet, and a
  single PNG only where the sheet shows a problem.

### GPU time per part of the frame

`SHOTS_GPU=1 npm run gpu-profile` loads the built site at alpgrum, brusio
and poschiavo at 1080p and books every draw's GPU time, from
`EXT_disjoint_timer_query_webgl2`, to its group: terrain, foliage, water,
the finishing pass, the resolve, the Ultra shadow map and AO. The header of
`scripts/gpu-profile.ts` lists its other modes: overdraw per group, frame
timing without queries, uploads, a CPU profile and 1080p grabs for pixel
differences.

### Batches move the world instead of reloading it

Loading the 42 km world is most of what a world shot costs. In a batch, the
first world shot loads the page; every world shot after it calls
`window.__setShot(search)` with the query string it would have loaded. The
engine applies it the way a fresh page would: the pinned quality and render
scale, the time, the weather (the blend and the two-minute snowline land at
once), the flight preset or `--view=` camera, the train clock (`trainTime=`,
or the time that puts a train in view), `trainView=`, the camera and
`look=`. It then clears `__sceneReady` and `__sceneSettled`. `__sceneReady`
comes back on the next presented frame. `__sceneSettled` comes back once the
terrain levels, foliage cells and buildings around the new camera are done,
checked no sooner than two 5 Hz ticks after the move, since those ticks are
what replan them.

A moved shot's JSON has `movedFrom`, the URL the world was loaded from, and
no `firstFrame`, because nothing was fetched. Take first-frame bytes from a
shot that loaded, or with `--reload`, which turns batching off. A shot that
throws also makes the next one reload. Model shots and the step 1
placeholder always reload.

Measured on the built site on the GPU, `--no-png`, alpgrum, poschiavo and
brusio at noon in clear weather:

| | alpgrum | poschiavo | brusio | Seconds per shot |
|---|---|---|---|---|
| `--reload` | 16.7 s | 16.3 s | 15.6 s | 16.2 |
| Batch | 16.7 s (loads) | 1.0 s | 3.2 s | 7.0, and 1 to 4 for each moved shot |

Draw calls, triangles, trees drawn and chunks in view are identical between
the two for all three presets (77, 69 and 51 draw calls; 1,120,843,
1,107,757 and 1,292,489 triangles). What differs are running totals and
caches: `geometries`, `treesHeld` and `foliageCellsGenerated` are higher
after a move, since cells and geometry from the earlier camera are kept, and
`terrainLevels` can differ for chunks out of view. The step 12 sweep of 60
numbers-only shots with 3 s of frame timing each took 5.5 s a shot.

`--pose=lat,lon,above,lookLat,lookLon` starts the flight camera at that
place, `above` metres over the ground, looking at the second point, for a
view no preset shows. It becomes `?pose=` in the URL.

`--peaks=1` shows the peak name boards, which shots leave out otherwise.

`npm run shots -- placeholder` renders the step 1 scene.

## The model preset

```
npm run shots -- model --model=fixtures/cube --view=front|side|threequarter
```

Shows one file from `public/models/` on a neutral ground at noon, with the
shared toon material and the inverted-hull outline, framed to its bounding box
so two models of different sizes fill the frame the same way. `--model=` takes
a name, or one folder and a name. Shots land in `renders/step3/` and are named
`model-<model>-<view>-<theme>-<shot>.png`, with any slash turned into a dash.

The model has to exist in `public/models/` first. The test models are fixtures
and are not committed, so run `npm run models` before rendering one.

### Why the preset looks the way it does

`front` and `side` are the model's real front and side. `npm run models` turns
every model to face +Z with +Y up, from the axes the manifest entry declares in
`orient`, so the three views mean the same thing for a Kenney railcar that was
long on X and a Poly Pizza animal that was long on Z.

The sun is at a different angle from the placeholder world's, and front and
side are yawed about 17 degrees off their axis. Dead on, a flat-sided model
fills the frame with one face and one tone, and the render cannot tell a
working toon ramp from a flat fill. The yaw brings a second face into frame,
and its sign has to be toward +Z: the review sun points up and toward -Z, so a
+Z face lands on the shaded step while a -Z face stays lit. Measured on the
cube fixture, lit red is (165,11,33), shaded red is (124,6,22) and lit grey is
(154,154,144). `front` shows shaded red with a lit grey sliver, `side` shows lit
grey with a shaded red sliver, and `threequarter` shows all three. So all three
views carry both steps of the ramp.

The lens is long: 20 degrees for front and side, 28 for threequarter. A review
exists to judge proportions, and at the 60 degrees the world uses, the near end
of a model is visibly larger than its far end and length against height cannot
be read. At 20 degrees the camera sits about 7.8 bounding spheres out and the
model reads close to orthographic. Threequarter stays wider because it is the
view that has to show depth, and at 20 degrees its two visible sides flatten
into one plane. The framing is unchanged by the lens: the distance is derived
from the field of view, so a model fills the same fraction of the frame either
way.

The ground sits a little below the model rather than level with its lowest
vertex. At the same height it buries the outline hull's downward push and every
edge touching the ground loses its line.

The ground is a two-tone checker, not a flat grey. The palette runs from
`dragonFur` #f6f7fa to `coachWindow` #1a2530, and no single tone separates from
both ends: the best possible flat grey leaves a worst-case contrast of 1.18
against one palette colour. `roofDarkGrey` and `wallPaleGrey` as alternating
squares leave a worst case of 2.49 across the whole palette in both steps of the
ramp, so every model reads against at least one square. The squares are about
one model wide, which also gives a sense of scale.

## The world presets

```
npm run shots -- alpgrum poschiavo brusio --view=aerial,track --step=step4
```

`alpgrum`, `poschiavo` and `brusio` show the real world (step 4 on). `--view=`
picks the camera: `aerial` is 300 m above the place and 300 m out, looking at
the track; `track` is 60 m above the line, 250 m before the place, looking
along it; `station` is 60 m up and 180 m out, close enough for the station
labels. `ground` is at eye height, 2.5 m over the terrain, 150 to 400 m
from the place on whichever spot sees it best at about its own height; `high`
is 200 m up and 400 m out. Both are the step 8 foliage reviews. `village`
is 30 m up and 160 m out, the step 12 house review.

`--quality=low,medium,high` renders each shot at those quality levels instead
of the pinned high, and adds the level to the file name. The cameras are
computed in `app/engine-webgl/presets.ts` from the places' coordinates. Since step 7
there is no separate review camera: the flight camera starts at the chosen
view when `--view=` is given, and the file name keeps the view part.
`diavolezza` is a snow review from 200 m above the Diavolezza
summit, and `ospizio` the step 10 snow review over Ospizio Bernina. Files are named `<preset>-<view>-<time>-...`. `--only-changed` does
not apply, because a world shot has no single source file.

A world shot waits for `__sceneSettled`, so the streamed tiles, buildings and
forests are all in the picture. Its JSON carries `firstFrame`: every file
fetched before `__sceneReady`, with raw and brotli q5 bytes. Take it with
`--built`, because under `nuxt dev` the JS is unbundled; `check-budget` reads
the newest one and fails over 4 MB. `--fly=30` then flies the camera from
St. Moritz to Tirano in 30 s and records `flight`: the longest frame, the
longest `renderer.render`, the longest main-thread work outside it and the
longest long task.

## The flight view

```
npm run shots -- lagobianco alpgrum poschiavo brusio morteratsch --cam=fly --step=step5
```

`--cam=fly`, the default, opens the flight preset of that name
(`app/engine/flight/presets.ts`); without `--view=` the file name has no view
part. The flyer is held at the preset until the first input, so the shot shows
the preset exactly.

`npm run flights -- [keyboard] [touch] [dives] [bank] [cross]` (all when none is
named) drives the flyer with real key and touch events and writes the path and
clearance JSONs, `bank-turn.png` and `cross.json` to `renders/step5/`. The
touch flights run in Pixel 7 emulation turned to landscape, with CDP touch
events. `SHOTS_PORT` and `--built` work as for the shots.

## The other cameras

```
npm run shots -- brusio --cam=fly,train,ride,cinematic --trainTime=5889 --step=step7
```

`--look=forward,left,right,back,up,ahead-left,ahead-right` turns the ride camera in its seat to
look along the coach, square across it (left and right as seen facing the
direction of travel), back at the rear end, forward and up at the roof
glass, or 40 degrees off forward toward a side, out of a window at what comes next, and adds `-look-<direction>` to the name. `window.__cameras.look()`,
`lookAngles(yaw, pitch)` and `seat(coach)` do the same from a script.

`--cam=train`, `ride` and `cinematic` open on the train nearest the flight
preset, already settled: the train camera at its place behind the train, the
ride camera in its seat, the cinematic camera at its first spot. The old
`chase` name is gone; `fly` replaced it.

`npm run cameras -- [keys] [touch] [ride] [cinematic]` (all when none is
named) writes the step 7 checks to `renders/step7/`: every key pressed and
the controls hint read (`keys.json`); every HUD button and the two-finger tap
in Pixel 7 landscape with CDP touch events, and the dock in portrait
(`touch.json` and three PNGs); a ride through the Brusio spiral with the eye
measured in the coach frame at every 0.1 s of train time and a frame every
10 s (`ride.json`, `ride-NN.png`); the cinematic camera from Ospizio Bernina
to Alp Grüm with the frustum margin of the train's bounding sphere at every
0.1 s and a frame every 10 s (`cinematic.json`, `cinematic-NN.png` and one
contact sheet). The runs step the held train clock through
`window.__cameras.advance`, so the numbers do not depend on how fast the
software renderer draws.

The R check in `keys.json` follows the ride entry since the camera polish:
the eye eases to a point 5 m outside the seat's window (0.3 m up), and the
next frame is in the seat. It samples the eye in the coach frame every
frame, fails if the last eased frame is more than 0.5 m from that point,
and reports how close the ease came to the coach body. The browser is
chosen by `glArgs()`, so `SHOTS_GPU=1` runs it on the GPU.

## Placing the trains

Without train flags the timetable starts with a train running where the
opening view can see it, 300 m to 1.8 km out, so every preset has one in
view. `--trainTime=<seconds>` sets the timetable time instead, and
`--trainView=<metres>` moves the camera that far from the middle of train 0.
A review URL holds the train clock, so the picture is exact. Both flags apply
to every shot in the run and add `-trainTime5889-trainView100` to the name.

```
npm run shots -- brusio --cam=fly --trainTime=5889 --trainView=100 --step=step6 --built
```

`npm run test:trains` prints the times it uses: mid-spiral at Brusio and both
trains standing at Poschiavo.
## The water line

```
npx tsx scripts/water-shots.ts [--lake=bianco|poschiavo] [--time=noon] [--step=step9]
```

No preset reaches the water line, so this script works out poses from the
lake data, opens the flight preset near the lake, moves the flyer there with
`window.__flyer` and holds it. `bianco` renders directly under the Lago Bianco
surface looking level, under it looking up, and 3 m over shallow water at
the shore; `poschiavo` renders Lago di Poschiavo from 260 m over its north
shore. PNG and JSON land in `renders/<step>/` as for the other shots.
`SHOTS_PORT` reuses a server.

## Many shots in one run

Every multi-valued flag takes a comma-separated list, or can be repeated:

```
npm run shots -- model --all-models --view=front,side,threequarter
npm run shots -- model --model=train/consist,track/track-tile --view=side
npm run shots -- placeholder --time=noon,golden --weather=clear,snow
```

`--all-models` reads `scripts/models.manifest.json` and takes every shipped
model, skipping the fixtures.

A batch starts the server once, launches Chromium once and reuses one page per
theme. That is where the time goes: a shot on its own pays about 11 s of server
start and browser launch and 3 to 4 s of actual work.

| | Seconds per shot | The 87-shot step 3 set |
|---|---|---|
| One process per shot | about 15 | 17 minutes |
| One batch | 3.9 | 5 minutes 40 |

Two more seconds per shot came from dropping the settle wait from 6 s to 350 ms.
Every URL the script opens carries `shot=`, which pins the quality level and the
render scale, so the opening quality probe the 6 s was waiting out never runs.

Batching changes no pixels. Rendering three models one invocation each and then
as one batch gives PNGs that differ only inside the HUD's FPS readout: 0, 137
and 257 differing pixels, every one of them inside that box.

### Rendering again after one fix

```
npm run shots -- model --all-models --view=front,side,threequarter --only-changed
```

`--only-changed` skips a shot whose PNG is newer than the GLB it draws, so a
re-run after fixing one manifest entry re-renders that entry and nothing else.
`--skip-existing` skips any shot whose PNG is already there, whatever its age.

Each shot prints a line with its name and how long it took, and the run ends
with a summary. A failed shot is listed by name and the exit code is non-zero,
so a batch in a loop never fails silently.

### Serving the built site instead

`--built` serves `.output/public` with a static server instead of running
`nuxt dev`. It needs `npm run build` first. The dev server is the default
because it is one command with no build step, and once it is warm it answers a
navigation in about the same time, so the build would have to pay for itself
over more shots than a review usually takes.


## What happens

1. The script takes a free port, or `SHOTS_PORT` if that is set. If something
   is already serving a Bernina page there it is reused and is not killed at
   the end; otherwise `nuxt dev` is started and stopped with the run. A batch
   does this once for every shot in it.
2. Chromium launches headless with the WebGPU flags from `webgpuArgs()` in
   `scripts/lib/gl-args.ts`, on the machine's GPU: the game at `/` draws
   only on WebGPU, and without them it shows the no-WebGPU notice. One
   browser for the whole batch, and one page per theme, because
   `colorScheme` is a browser context setting.
3. The page opens at
   `/?preset=<preset>&time=<time>&weather=<weather>&cam=<cam>&shot=<n>`.
   Unknown values fall back to defaults instead of throwing, so a typo still
   renders something.
4. The script waits for `window.__sceneReady`, then 350 ms for a couple of
   presented frames. A review URL is pinned, so nothing about the picture can
   change after that.
5. A 1600 by 900 PNG is written to `renders/<step>/`, next to a JSON with the
   `renderer.info` numbers and any console errors. The JSON is what makes a
   performance regression visible in a diff.

The step folder comes from a preset table in `shots.ts`, or from `--step=`.

## Review renders are pinned

A URL that carries `shot=` is a review render. Both performance dials are
frozen for it: quality is forced to high and the render scale to 1.0, and
neither moves again no matter how slow the renderer is. Without that, a shot
taken through SwiftShader would record whatever quality the software
rasteriser earned, and two runs of the same URL would not match.

`quality=low|medium|high` and `scale=0.25` to `scale=1` override the pinned
values when you want to see a specific setting. Frame times are still measured
and still reported in the overlay and the JSON; only the dials are frozen.

A plain visit to `/` carries no `shot=`, so the auto-probe and the dynamic
render scale work normally there.

## The debug overlay

`--debug` presses the backtick key before the shot, so the overlay's fps, frame
time, draw calls, triangles, chunks in view, render scale and quality level are
baked into the PNG. The file name gains a `-debug` suffix. The same numbers are
always in the JSON next to every shot, with or without the flag.

## Ports

The script takes a free port from the OS and starts its own `nuxt dev` on it.
Set `SHOTS_PORT` to reuse a server you already have open. A port that answers
with anything other than a Bernina page is never screenshotted, so another
project on 3000 cannot be captured by mistake.

## Themes

`--theme=both` renders the page twice, once with Playwright's `colorScheme`
set to `dark` and once to `light`. The HUD carries its own dark plate, so both
must stay readable. Step 7 requires this check; step 1 uses it to prove the
HUD holds up.

## The review protocol

A render is not finished when the PNG exists. Claude opens every PNG with its
image tool and writes one line per render: fine, or what is wrong and what it
changed. Only after that does it show the user. When a render looks bad, say so
and fix it first.

## Exit code

The script exits 1 if any shot logged a console error. The errors are in the
JSON next to the PNG.

## Step 11: missions, animals and the HUD on every screen

```
npm run missions -- [--only=<spot>|--only=animals] [--built]
npm run hud -- [--built]
npm run flights -- touch portrait --preset=lagobianco [--built]
```

`missions` opens the page once per postcard spot with the spot's `time=`
and `weather=` in the URL, calls `window.__missions.stage(id)` (the stored
pose, a train put where the spot needs one, the ride camera, the dog at its
station) and presses P. Every spot must be earned, the ibex and dog spots
must also earn their animal, and the journal must end with twelve photos.
The modal's Download link is clicked and Playwright's download event must
bring a JPEG; Firefox runs the same when Playwright has it installed.
`ibex-herd.png` and `dog.png` are the animals up close. Everything lands in
`renders/step11/` with `missions.json`.

`hud` loads the page at Pixel 7, iPhone SE, iPad and 640 by 360 in both
orientations and at 1080p and 1440p, and fails when two HUD pieces overlap,
when one leaves the viewport or, on touch screens, reaches into a touch zone
(`engine/flight/zones.ts`), or when a dock button is under 48 px. With the
controls hint, the menu (at the top and scrolled down to the credits), the
journal and the photo modal open, it also fails when a button or link
inside a panel covers a line of text that is not its own, when text runs
past its panel's right edge, or when text is cut short by an ellipsis. Text
is measured per line with a `Range`, clipped to its panel, so lines
scrolled out of view do not count. On a phone on its side the menu must
also clear the info panel. In Pixel 7 portrait and landscape it slides the
throttle to both ends with CDP touch events. PNGs (`<size>.png`, `-menu`,
`-credits`, `-journal`, `-photo`) and `hud.json` land in
`renders/step11/hud/`.

`flights -- portrait` is the touch flight to the nearest station with the
phone held upright.

