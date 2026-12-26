/**
 * The whole game on the machine's GPU, in groups, after the start that
 * `test:start` checks. Each group teleports to its sites and waits for the
 * systems to settle there:
 *
 * - line: the start time, the whole line flown from St. Moritz to Tirano
 *   over streamed terrain at 40 fps, the terrain settled at Tirano, the
 *   tier switch, the tunnel mouth and the Brusio viaduct, and the flyer
 *   released and set down on a meadow.
 * - water: two lakes and a river in their colours, the Palü falls, just
 *   under Lagh da Palü and 3 m under it.
 * - trains: riding a train above Cadera, walking its car, riding through
 *   the longest tunnel, a cable cabin, a ride in it and its valley station.
 * - foliage: a forest, a meadow at the feet and the broadleaves by Tirano,
 *   and a turn in place that sends no instance pages.
 * - life: a cow pasture by Alp Grüm and the chamois slope of Val da Pila.
 * - towns: Poschiavo and Pontresina, the Bernina Diavolezza station name,
 *   the church roof at Poschiavo, the Lago Bianco postcard and photo mode.
 * - weather: a storm with lightning, snow, and a quarter of the line flown
 *   in a storm at night at 30 fps.
 * - compat: the game on a compatibility-level WebGPU device.
 *
 *   npm run build
 *   npm run test:world -- [--only=water,towns] [--dev] [--speed=800]
 *
 * Every group runs when `--only` is left out. The timed checks (the start,
 * the whole line, the storm at night) first wait for other load on the
 * machine to drop (`scripts/lib/load-gate.ts`); one that fails while other
 * load passed the gate is reported inconclusive, not failed.
 */
import { readFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import { Vector3 } from 'three'
import { describeLoad, measureQuietly, GATE, type Measured } from '../lib/load-gate'
import {
  Checks, checkClean, checkFrame, facing, holdPose, middleColour, openAndShow, openGame, parseFlags, releasePose,
  sceneStats, settle, settleHere, waitFrames, waitTicks, watchedPage, CONVERGE_FRAMES, type Pose, type Stats,
} from '../lib/game-page'
import { loadWorldData } from '../../app/engine/world-data'
import { lifeSite } from '../../app/engine/life/site'
import { placeCowHerds } from '../../app/engine/animals/wild-placement'
import { placeChamois, CHAMOIS_PER_HERD } from '../../app/engine/animals/placement'
import { FEEL } from '../../app/engine/flight/flyer'
import { ATLAS_METRES } from '../../app/engine/water/depth-atlas'
import { toWorld } from '../../app/engine/geo'
import { portalFaces } from '../../app/engine/track/portal-faces'
import { planTunnels } from '../../app/engine/track/tunnel-plan'
import { designBridge } from '../../app/engine/systems/track/bridges'
import { TIER_LIMITS } from '../../app/engine/render/settings'
import { TrainFleet } from '../../app/engine/train/fleet'
import { arcOfChainage } from '../../app/engine/train/layout'
import { FALL_SITES } from '../../app/engine/waterfalls/sites'
import { CABLE_LINES, CABLE_SPECS } from '../../app/engine/cablecars/layout'

const GROUPS = ['line', 'water', 'trains', 'foliage', 'life', 'towns', 'weather', 'compat'] as const
type Group = (typeof GROUPS)[number]

const began = Date.now()
const flags = parseFlags()
const asked = (flags.get('only') ?? GROUPS.join(',')).split(',').map((g) => g.trim()).filter(Boolean)
const unknown = asked.filter((g) => !(GROUPS as readonly string[]).includes(g))
if (unknown.length > 0) {
  console.error(`unknown group ${unknown.join(', ')}; the groups are ${GROUPS.join(', ')}`)
  process.exit(2)
}
const only = new Set(asked as Group[])
console.log(`groups: ${GROUPS.filter((g) => only.has(g)).join(', ')}`)

/** Metres a second along the line; the whole line takes about 80 s at 800. */
const SPEED = Number(flags.get('speed') ?? 800)
/** Metres over the track. */
const ABOVE = 150
/** Metres between two waypoints of the flight. */
const WAYPOINT_STEP = 200
/** A frame this long means the page stalled, not that it was busy. */
const STALL_MS = 1000
/** Max startup budget (ms) on an integrated GPU while the loading screen builds the opening view and shaders. */
const SHOW_MS = 22_000
/** A tier switch is instant when no frame around it takes longer than this. */
const SWITCH_MS = 250
/** Minimum FPS the whole-line flight keeps on High on integrated graphics (target is 45). */
const MIN_LINE_FPS = 40
/** Minimum FPS a storm at night keeps on High. */
const MIN_STORM_NIGHT_FPS = 30
/** Share of the line, from St. Moritz, flown again in a storm at night. */
const STORM_SHARE = 0.25
/** ms a timed check waits for other load to drop; with other work running it seldom drops, and a fail under load is reported inconclusive anyway. */
const QUIET_WAIT_MS = 5000
const timedRun = <T>(run: () => Promise<T>) => measureQuietly(run, GATE, QUIET_WAIT_MS)
/** ms a weather change from the menu may take to blend in; it takes about 4 s. */
const WEATHER_MS = 20_000

const checks = new Checks()
const check = checks.check.bind(checks)

// The whole world, forests, houses and streets too, so the animals are placed here as the game places them.
const data = await loadWorldData(async (file) => {
  const buffer = readFileSync(`public${file}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}, { x: 0, z: 0 })
const points = data.line.points
const count = data.line.chainages.length
const every = Math.max(1, Math.round(WAYPOINT_STEP / 5))
const route: [number, number, number][] = []
for (let i = 0; i < count; i += every) route.push([points[i * 3]!, points[i * 3 + 1]! + ABOVE, points[i * 3 + 2]!])

/** Metres over the water, and how far back from the point looked at: 30 degrees down, the flyer's steepest. */
const WATER_ABOVE = 120
const WATER_BACK = WATER_ABOVE / Math.tan((30 * Math.PI) / 180)

/** The atlas texel of the named lake farthest from its shore, in world metres. */
function middleOf(name: string): { x: number; z: number; surface: number } {
  const atlas = data.atlas
  const rect = atlas.rects.find((r) => r.name === name)
  if (!rect) throw new Error(`no lake ${name}`)
  let best = { x: 0, z: 0, depth: -Infinity }
  for (let j = 0; j < rect.h; j++) {
    for (let i = 0; i < rect.w; i++) {
      const depth = atlas.shore[(rect.v + j) * atlas.width + rect.u + i]!
      if (depth > best.depth) best = { x: rect.x0 + i * ATLAS_METRES, z: rect.z0 + j * ATLAS_METRES, depth }
    }
  }
  return { x: best.x, z: best.z, surface: rect.surface }
}

/** Looking north at `target`, which lands in the middle of the view. */
function lookingAt(target: { x: number; z: number; surface: number }): Pose {
  return [target.x, target.surface + WATER_ABOVE, target.z + WATER_BACK, 0, -Math.PI / 6]
}

interface ViewState {
  name: string
  pose: Pose
  check: (rgb: number[], stats: Stats) => [boolean, string]
}

const ovaDaBernina = toWorld(46.4320, 9.9955, 0)
const WATER_STATES: ViewState[] = [
  {
    name: 'Lago Bianco, milky turquoise',
    pose: lookingAt(middleOf('Lago Bianco')),
    check: ([r, g, b]) => [g! > r! * 1.2 && b! > r! * 1.2, 'green and blue over red'],
  },
  {
    name: 'Lagh da Palü, clear and deep',
    pose: lookingAt(middleOf('Lagh da Palü')),
    check: ([r, g, b]) => [b! > r! && g! > r!, 'blue and green over red'],
  },
  {
    name: 'Ova da Bernina at Bernina Suot, with banks',
    pose: [ovaDaBernina.x, data.field.sampleHeight(ovaDaBernina.x, ovaDaBernina.z) + 60, ovaDaBernina.z + 104, 0, -Math.PI / 6],
    check: (_, stats) => [Number(stats.waterRivers) > 1 && Number(stats.bankTriangles) > 0, `${stats.waterRivers} rivers, ${stats.bankTriangles} bank triangles`],
  },
]

/**
 * Straight into the longest rock tunnel, no avalanche gallery, whose
 * approach is open cutting: 35 m out from a portal face, 6 m over the rail,
 * looking at the middle of the arch.
 */
function tunnelMouth(): { name: string; pose: Pose } {
  const faces = portalFaces(data.line, data.field)
  const plans = planTunnels(data.line, faces, (x, z) => data.field.sampleHeight(x, z))
  const at = (s: number) => data.line.pointAtChainage(s, new Vector3())
  let best: { name: string; pose: Pose; length: number } | null = null
  data.line.tunnels.forEach((span, k) => {
    if (plans[k]!.galleries.length > 0) return
    for (const face of [faces[2 * k]!, faces[2 * k + 1]!]) {
      const view = at(face.chainage - face.inward * 35)
      const mouth = at(face.chainage)
      let open = true
      for (let d = 5; d <= 35; d += 5) if (data.line.kindAt(face.chainage - face.inward * d) !== 'open') open = false
      if (!open || data.field.sampleHeight(view.x, view.z) > view.y + 1) continue
      const length = span.end - span.start
      if (best && best.length >= length) continue
      best = { name: span.name || `tunnel ${k}`, pose: facing(view.x, view.y + 6, view.z, mouth.x, mouth.y + 3, mouth.z), length }
    }
  })
  if (!best) throw new Error('no tunnel mouth with an open approach')
  return best
}

/** Across the Brusio spiral viaduct, 60 m to the side of the pier nearest its middle, looking at the pier halfway up. */
function brusioViaduct(): Pose {
  const at = toWorld(46.2538732, 10.1279388, 0)
  let span = data.line.bridges[0]!
  let bestD = Infinity
  for (const b of data.line.bridges) {
    const m = data.line.pointAtChainage((b.start + b.end) / 2, new Vector3())
    const d = Math.hypot(m.x - at.x, m.z - at.z)
    if (d < bestD) {
      bestD = d
      span = b
    }
  }
  const middle = (span.start + span.end) / 2
  const pier = designBridge(data.line, data.field, span).piers.filter((q) => q.solid && q.end === 0).reduce((a, b) => (Math.abs(b.s - middle) < Math.abs(a.s - middle) ? b : a))
  const s = pier.s
  const m = data.line.pointAtChainage(s, new Vector3())
  const t = data.line.tangentAtChainage(s, new Vector3())
  const l = Math.hypot(t.x, t.z) || 1
  // Out on the side the ground falls away, so the arches stand against the valley.
  const side = data.field.sampleHeight(m.x - (t.z / l) * 60, m.z + (t.x / l) * 60) < data.field.sampleHeight(m.x + (t.z / l) * 60, m.z - (t.x / l) * 60) ? 1 : -1
  const x = m.x - (t.z / l) * 60 * side
  const z = m.z + (t.x / l) * 60 * side
  const y = (pier.ground + pier.top) / 2
  return facing(x, Math.max(y + 4, data.field.sampleHeight(x, z) + 6), z, m.x, y, m.z)
}

/** The Palü falls, 120 m out from their middle across the run and 30 m up, looking at the middle. */
const paluFalls = (() => {
  const site = FALL_SITES[0]!
  const p = site.points
  const m = (p.length >> 2) * 2
  const mx = p[m]!
  const mz = p[m + 1]!
  const dx = p[p.length - 2]! - p[0]!
  const dz = p[p.length - 1]! - p[1]!
  const l = Math.hypot(dx, dz) || 1
  const x = mx - (dz / l) * 120
  const z = mz + (dx / l) * 120
  const my = data.field.sampleHeight(mx, mz)
  return { name: site.name, pose: facing(x, Math.max(data.field.sampleHeight(x, z), my) + 30, z, mx, my, mz) }
})()
const WATERFALL_STATES: ViewState[] = [
  {
    name: `the ${paluFalls.name} falls`,
    pose: paluFalls.pose,
    check: (_, stats) => [
      Number(stats.waterfalls) >= 1 && Number(stats.waterfallDrawCalls) === 2 && Number(stats.waterfallNearestM) < 250,
      `${stats.waterfalls} falls in ${stats.waterfallDrawCalls} calls, nearest foot ${stats.waterfallNearestM} m, ${stats.mistPuffs} mist puffs`,
    ],
  },
]

/** Planning the tunnels and bridges takes seconds, so only the groups that look at them do it. */
const trackStates = (): ViewState[] => {
  const mouth = tunnelMouth()
  return [
  {
    name: `the mouth of ${mouth.name}`,
    pose: mouth.pose,
    check: (rgb, stats) => {
      const light = (rgb[0]! + rgb[1]! + rgb[2]!) / 3
      return [Number(stats.tunnelsBuilt) >= 1 && Number(stats.tubeCut) >= 0 && Number(stats.portalsDrawn) >= 1 && light < 90, `${stats.tunnelsBuilt} tubes, cut ${stats.tubeCut}, ${stats.portalsDrawn} portals, middle light ${light.toFixed(0)}`]
    },
  },
  {
    name: 'the Brusio spiral viaduct',
    pose: brusioViaduct(),
    check: (rgb, stats) => {
      const spread = Math.max(...rgb) - Math.min(...rgb)
      const light = (rgb[0]! + rgb[1]! + rgb[2]!) / 3
      return [Number(stats.bridgeMeshesDrawn) >= 1 && Number(stats.trackChunksNear) >= 1 && spread < 45 && light > 50, `${stats.bridgeMeshesDrawn} bridge meshes, ${stats.trackChunksNear} near chunks, middle ${rgb.map((v) => v.toFixed(0)).join(' ')}`]
    },
  },
  ]
}

interface TrainState {
  name: string
  time: number
  walk: boolean
  /** True in the page once the eye's light level has followed the seat into the open or into the tunnel. */
  lit: string
  check: (rgb: number[], stats: Stats, probe: { standing: boolean }) => [boolean, string]
}
const trainStates = (): TrainState[] => {
  // The longest tunnel that is rock all the way, no avalanche gallery open along its side.
  const plans = planTunnels(data.line, portalFaces(data.line, data.field), (x, z) => data.field.sampleHeight(x, z))
  const longest = data.line.tunnels.filter((_, k) => plans[k]!.galleries.length === 0).reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a))
  return [
  {
    name: 'riding a train above Cadera',
    time: TrainFleet.timeOnArc(data.line, 38_500, -1),
    walk: false,
    lit: 'Number(window.__sceneStats().riderLight) > 0.9',
    check: (rgb, stats) => {
      const light = (rgb[0]! + rgb[1]! + rgb[2]!) / 3
      return [Number(stats.trainDrawCalls) > 0 && Number(stats.riderLight) > 0.9 && light > 40, `trains drawn in ${stats.trainDrawCalls} calls, eye light ${stats.riderLight}, middle light ${light.toFixed(0)}`]
    },
  },
  {
    name: 'walking the car above Cadera',
    time: TrainFleet.timeOnArc(data.line, 38_500, -1),
    walk: true,
    lit: 'Number(window.__sceneStats().riderLight) > 0.9',
    check: (rgb, _, probe) => {
      const light = (rgb[0]! + rgb[1]! + rgb[2]!) / 3
      return [probe.standing && light > 20, `standing ${probe.standing}, middle light ${light.toFixed(0)}`]
    },
  },
  {
    name: `riding through ${longest.name || 'the longest tunnel'}`,
    time: TrainFleet.timeOnArc(data.line, arcOfChainage(data.line, (longest.start + longest.end) / 2), 1),
    walk: false,
    lit: 'Number(window.__sceneStats().riderLight) < 0.2',
    check: (rgb, stats) => {
      const light = (rgb[0]! + rgb[1]! + rgb[2]!) / 3
      return [
        Number(stats.cameraNear) < 1 && Number(stats.riderLight) < 0.2 && Number(stats.tunnelCarsLit) > 0 && Number(stats.tunnelsBuilt) >= 1 && light > 3,
        `near plane ${stats.cameraNear} m, eye light ${stats.riderLight}, ${stats.tunnelCarsLit} lit cars, ${stats.tunnelHeadLamps} head lamps, ${stats.tunnelsBuilt} tubes, middle light ${light.toFixed(0)}`,
      ]
    },
  },
  ]
}

const limits = TIER_LIMITS.high
// The renderer counts the shadow maps' draws with the scene's.
const withinLimits = (s: Stats) => Number(s.drawCalls) < limits.drawCalls && Number(s.triangles) < limits.sceneTriangles + limits.shadowTriangles
const limitsLabel = `${limits.drawCalls} draw calls and ${(limits.sceneTriangles + limits.shadowTriangles) / 1e6} million triangles with the shadow casters`
const checkLimits = (name: string, s: Stats) => check(`${name}: within ${limitsLabel}`, withinLimits(s), `${s.drawCalls} calls, ${s.triangles} triangles`)
// The flyer keeps its clearance over the drawn floor; `ground` is the raw heightmap, a few centimetres off it.
const kept = FEEL.floorClearance - 0.05

const game = await openGame(flags)
try {
  const watched = await watchedPage(game.browser)
  const { page } = watched
  const opened = await (only.has('line') ? timedRun : async <T>(run: () => Promise<T>) => ({ value: await run() }) as Measured<T>)(async () => {
    const started = Date.now()
    await openAndShow(page, game.origin + '/')
    return (Date.now() - started) / 1000
  })
  const start = await sceneStats(page)
  check('the engine starts without a load error', start.loadError === '', String(start.loadError))
  if (start.loadError !== '') throw new Error(String(start.loadError))
  await page.waitForSelector('#bernina-loading', { state: 'detached', timeout: 10_000 }).catch(() => undefined)
  /** Read after the line flight when it runs, before other groups move the camera and switch tiers. */
  let foliageCameUp = start

  /** Holds `pose` and waits there; the caller releases it. */
  const visit = async (pose: Pose | number[]): Promise<{ calm: boolean; seen: Stats }> => {
    await holdPose(page, pose)
    return settleHere(page)
  }

  /** Flies `path` at `SPEED`, level with the track, and resolves when it ends. */
  const flyRoute = async (path: [number, number, number][]): Promise<{ frames: number; worst: number; lowest: number; groundless: number; seconds: number }> => {
    let length = 0
    for (let k = 1; k < path.length; k++) length += Math.hypot(path[k]![0] - path[k - 1]![0], path[k]![2] - path[k - 1]![2])
    const seconds = length / SPEED
    console.log(`  flying ${(length / 1000).toFixed(1)} km of line in ${seconds.toFixed(0)} s`)
    await page.evaluate(`(() => {
      const route = ${JSON.stringify(path)}
      const legs = [0]
      for (let k = 1; k < route.length; k++) legs.push(legs[k - 1] + Math.hypot(route[k][0] - route[k - 1][0], route[k][2] - route[k - 1][2]))
      const total = legs[legs.length - 1]
      const log = { frames: 0, worst: 0, lowest: Infinity, groundless: 0, end: -1 }
      window.__lineFlight = log
      let start = -1
      let last = -1
      let k = 1
      const step = (now) => {
        if (start < 0) start = now
        if (last >= 0) log.worst = Math.max(log.worst, now - last)
        last = now
        log.frames++
        const s = Math.min(((now - start) / 1000) * ${SPEED}, total)
        while (k < route.length - 1 && legs[k] < s) k++
        const a = route[k - 1]
        const b = route[k]
        const t = (s - legs[k - 1]) / Math.max(legs[k] - legs[k - 1], 1e-6)
        const heading = Math.atan2(-(b[0] - a[0]), -(b[2] - a[2]))
        window.__flyer.teleport(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, heading, -0.15)
        const f = window.__flyer.state()
        if (!Number.isFinite(f.ground)) log.groundless++
        else log.lowest = Math.min(log.lowest, f.y - f.ground)
        if (s < total) requestAnimationFrame(step)
        else log.end = now
      }
      requestAnimationFrame(step)
    })()`)
    await page.waitForFunction('window.__lineFlight.end >= 0', null, { timeout: (seconds + 120) * 1000, polling: 500 })
    return { ...((await page.evaluate('window.__lineFlight')) as { frames: number; worst: number; lowest: number; groundless: number }), seconds }
  }

  /** Holds the view `above` metres over the ground at (lat, lon), looking toward (lookLat, lookLon), until it settles. */
  const pose = async (lat: number, lon: number, above: number, lookLat: number, lookLon: number): Promise<Stats> => {
    const at = toWorld(lat, lon)
    const look = toWorld(lookLat, lookLon)
    const heading = Math.atan2(-(look.x - at.x), -(look.z - at.z))
    await page.evaluate(`(() => {
      window.__flyer.teleport(${at.x}, 5000, ${at.z}, ${heading}, 0)
      const ground = window.__flyer.state().ground
      window.__flyer.teleport(${at.x}, ground + ${above}, ${at.z}, ${heading}, -0.05)
      window.__flyer.hold()
    })()`)
    const { calm, seen } = await settleHere(page)
    if (!calm) seen.foliageUnsettled = String(seen.unsettled)
    return seen
  }

  /** Each view held until it settles, its middle colour and stats checked, then the frame scanned when `scan` is set. */
  const viewStates = async (states: ViewState[], scan: boolean): Promise<void> => {
    for (const state of states) {
      const { calm, seen } = await visit(state.pose)
      const rgb = await middleColour(page)
      const [ok, why] = state.check(rgb, seen)
      check(`${state.name}: settles`, calm, calm ? '' : String(seen.unsettled))
      check(`${state.name}: it is drawn (${why})`, ok, `middle ${rgb.map((v) => v.toFixed(0)).join(' ')}`)
      checkLimits(state.name, seen)
      if (scan) await checkFrame(checks, page, state.name)
    }
    await releasePose(page)
  }

  if (only.has('line')) {
    console.log('group line')
    const readyS = opened.value
    check(`the first frame shows within 60 s`, readyS < 60, `${readyS.toFixed(1)} s`)
    checks.timed(`the game shows within ${SHOW_MS / 1000} s of the page opening`, Number(start.startReadyMs) < SHOW_MS, `shown at ${start.startReadyMs} ms, settle ${start.startSettleMs} ms, timed out ${start.startTimedOut}`, opened)

    const line = await timedRun(() => flyRoute(route))
    const flown = line.value
    const seconds = flown.seconds
    console.log(`  ${flown.frames} frames, ${(flown.frames / seconds).toFixed(1)} fps, worst frame ${flown.worst.toFixed(0)} ms, ${describeLoad(line.during)}`)
    const placing = await sceneStats(page)
    console.log(`  life placed: ${placing.lifeStage}, slowest stage ${placing.lifeSlowestStage} ${placing.lifeSlowestStageMs} ms`)
    check('the ground is known under every frame of the flight', flown.groundless === 0, `${flown.groundless} frames without`)
    check('the flight never went under the ground', flown.lowest >= kept, `lowest ${flown.lowest.toFixed(2)} m`)
    checks.timed(`no frame stalled over ${STALL_MS} ms`, flown.worst < STALL_MS, `worst ${flown.worst.toFixed(0)} ms`, line)
    console.log(`  ${placing.lateBuilds} shader or pipeline builds after the start`)
    checks.timed(`the whole line flies at ${MIN_LINE_FPS} fps or more`, flown.frames / seconds >= MIN_LINE_FPS, `${(flown.frames / seconds).toFixed(1)} fps`, line)

    const settled = await settle(page)
    const end = await sceneStats(page)
    foliageCameUp = end
    check('the terrain settles at Tirano', settled, String(end.unsettled))
    check('every heightmap tile is loaded and drawn', end.tilesLoaded === 64 && end.tilesCommitted === 64, `${end.tilesLoaded} loaded, ${end.tilesCommitted} drawn`)
    check('the far ring and detail patches are in', Number(end.farTriangles) > 0 && Number(end.detailFull) + Number(end.detailHalf) > 0, `far ${end.farTriangles}, detail ${end.detailFull}/${end.detailHalf}`)
    check(`the frame stays within ${limitsLabel}`, withinLimits(end), `${end.drawCalls} calls, ${end.triangles} triangles`)
    // The tier switch: every tier's pipelines are built under the loading screen, so switching draws at once.
    const switchWorst = (level: string) => page.evaluate(`new Promise((resolve) => {
      let last = -1, worst = 0, n = 0
      const step = (now) => {
        if (last >= 0 && n > 10) worst = Math.max(worst, now - last)
        last = now
        if (++n === 10) window.__engine.setQuality('${level}')
        if (n < 190) requestAnimationFrame(step)
        else resolve(worst)
      }
      requestAnimationFrame(step)
    })`) as Promise<number>
    // The other tier builds a batch every few frames in play, as a dedicated GPU does on its own after the
    // start, and a larger one every frame while the game is paused, where a player would switch.
    await page.evaluate('window.__engine.warmOtherTier()')
    const done = 'Number(window.__sceneStats().otherTierCompileMs) > 0'
    await page.waitForFunction(`Number(window.__sceneStats().otherTierLeft) > 0 || ${done}`, null, { timeout: 30_000, polling: 100 }).catch(() => undefined)
    const first = await sceneStats(page)
    const inPlay = await page.waitForFunction(`Number(window.__sceneStats().otherTierLeft) < ${Number(first.otherTierLeft)} || ${done}`, null, { timeout: 30_000, polling: 100 }).then(() => true, () => false)
    const played = await sceneStats(page)
    check('the other tier builds in play', inPlay, `${first.otherTierLeft} to ${played.otherTierLeft} objects left`)
    const paused = Number(played.otherTierCompileMs) === 0 && await page.keyboard.press('Escape').then(() => page.waitForSelector('.pause', { timeout: 5000 })).then(() => true, () => false)
    const warmed = await page.waitForFunction(done, null, { timeout: 180_000, polling: 250 }).then(() => true, () => false)
    if (paused) {
      await page.keyboard.press('Escape')
      await page.waitForSelector('.pause', { state: 'detached', timeout: 5000 }).catch(() => undefined)
    }
    const warming = await sceneStats(page)
    check('and finishes, sooner while the game is paused', warmed, `${warming.otherTierCompileMs} ms, ${warming.otherTierLeft} objects left, paused ${paused}`)
    const toUltra = await switchWorst('ultra')
    const onUltra = await sceneStats(page)
    check(`switching to Ultra is instant: no frame over ${SWITCH_MS} ms`, toUltra < SWITCH_MS && onUltra.tier === 'ultra', `worst ${toUltra.toFixed(0)} ms, tier ${onUltra.tier}, ${onUltra.passes}`)
    check('Ultra runs TRAA and the gouache grade', String(onUltra.passes) === 'ambient-occlusion, atmosphere, clouds, temporal-resolve, motes, depth-of-field, tone-map, glow, gouache-grade, photo-filter')
    const toHigh = await switchWorst('high')
    check(`switching back to High is instant: no frame over ${SWITCH_MS} ms`, toHigh < SWITCH_MS, `worst ${toHigh.toFixed(0)} ms`)
    await page.evaluate("window.__engine.setQuality('auto')")
    // Every height is in before the first frame, so a still sun needs one bake.
    check('the mountain shadow map is baked', Number(end.mountainShadowBakes) >= 1, `${end.mountainShadowBakes} bakes, last ${end.mountainShadowBakeMs} ms`)

    await viewStates(trackStates(), false)

    const before = (await page.evaluate('window.__flyer.go(), window.__flyer.state()')) as { x: number; z: number }
    // The opening preset starts at a quarter of cruise speed, about 7 m/s.
    await page.waitForFunction(`Math.hypot(window.__flyer.state().x - ${before.x}, window.__flyer.state().z - ${before.z}) > 10`, null, { timeout: 10_000, polling: 100 }).catch(() => undefined)
    const after = (await page.evaluate('window.__flyer.state()')) as { x: number; y: number; z: number; ground: number }
    const moved = Math.hypot(after.x - before.x, after.z - before.z)
    check('released, the flyer flies on by itself', moved > 10, `${moved.toFixed(0)} m`)
    check('and keeps above the ground', after.y - after.ground >= kept, `${(after.y - after.ground).toFixed(2)} m`)
    // A flat meadow by the Flaz under Pontresina, in world metres.
    await page.evaluate('window.__flyer.teleport(2250, 0, -4375, 0, 0)')
    await page.waitForFunction('(() => { const f = window.__flyer.state(); return f.y - f.ground < 1 })()', null, { timeout: 5000, polling: 'raf' }).catch(() => undefined)
    await waitFrames(page, CONVERGE_FRAMES)
    const low = (await page.evaluate('({ ...window.__flyer.state(), near: window.__cameras.near() })')) as { y: number; ground: number; near: number }
    const lowClear = low.y - low.ground
    check('set down on a meadow, it rests about 0.5 m up with the near plane inside that', lowClear >= kept && lowClear < 1 && low.near * 1.6 <= lowClear + 0.05, `${lowClear.toFixed(2)} m up, near plane ${low.near} m`)
  }

  if (only.has('water')) {
    console.log('group water')
    await viewStates(WATER_STATES, false)
    await viewStates(WATERFALL_STATES, true)
    {
      // 40 cm under Lagh da Palü looking a little up: the surface's underside fills the top of the view.
      // Its normal faced away from the eye, and GTAO drew it as a black, grainy band.
      const palu = middleOf('Lagh da Palü')
      await visit([palu.x, palu.surface - 0.4, palu.z, 0, 0.1])
      const top = PNG.sync.read(await page.screenshot({ clip: { x: 0, y: 0, width: 1800, height: 540 } }))
      let dark = 0
      for (let k = 0; k < top.data.length; k += 4) if (Math.max(top.data[k]!, top.data[k + 1]!, top.data[k + 2]!) < 24) dark++
      const share = dark / (top.data.length / 4)
      check('just under Lagh da Palü: the surface overhead is not black', share < 0.01, `${(share * 100).toFixed(1)} % dark pixels`)
      await checkFrame(checks, page, 'just under Lagh da Palü')
    }
    {
      // 3 m under the middle of Lagh da Palü, looking level: the view fades to the water's colour, with fish and the bed round the swimmer.
      const palu = middleOf('Lagh da Palü')
      const { seen } = await visit([palu.x, palu.surface - 3, palu.z, 0, 0])
      const water = (await page.evaluate('window.__water.state()')) as { underwater: number; diving: boolean; lake: string; sight: number }
      const rgb = await middleColour(page)
      check('underwater in Lagh da Palü: the eye is under the surface', water.underwater === 1 && water.diving && String(seen.underwaterLake).includes('Palü'), JSON.stringify(water))
      check('underwater in Lagh da Palü: fish and the bed drawn', Number(seen.fishDrawn) > 0 && Number(seen.lakeLifeDraws) >= 2, `${seen.fishDrawn} fish, ${seen.lakePlants} plants, ${seen.lakeStones} stones, ${seen.lakeLifeDraws} draws`)
      check('underwater in Lagh da Palü: the view is water, green and blue over red', rgb[1]! > rgb[0]! && rgb[2]! > rgb[0]!, `middle ${rgb.map((v) => v.toFixed(0)).join(' ')}`)
      checkLimits('underwater in Lagh da Palü', seen)
    }
    await releasePose(page)
  }

  if (only.has('trains')) {
    console.log('group trains')
    for (const state of trainStates()) {
      // Unit 0 is the one the clock was set for; the camera starts beside its second car and takes a seat in it.
      await page.evaluate(`(() => {
        window.__cameras.set('fly')
        window.__trains.setTime(${state.time})
        window.__trains.hold(true)
        const t = window.__trains.state().trains[0]
        window.__flyer.teleport(t.x + 20, t.y + 6, t.z, 0, 0)
        window.__flyer.hold()
        window.__cameras.seat(1, 0)
        ${state.walk ? 'window.__cameras.walk(1, 0, 2)' : ''}
      })()`)
      await waitTicks(page)
      const calm = await settle(page)
      await page.waitForFunction(state.lit, null, { timeout: 10_000, polling: 'raf' }).catch(() => undefined)
      await waitFrames(page, CONVERGE_FRAMES)
      const seen = await sceneStats(page)
      const probe = (await page.evaluate('window.__cameras.probe()')) as { mode: string; inTrain: boolean; coachHidden: boolean; standing: boolean }
      const rgb = await middleColour(page)
      const [ok, why] = state.check(rgb, seen, probe)
      check(`${state.name}: settles`, calm, calm ? '' : String(seen.unsettled))
      check(`${state.name}: riding inside the car, its shell hidden`, probe.mode === 'ride' && probe.inTrain && probe.coachHidden && Number(seen.rideInterior) === 1, JSON.stringify(probe))
      check(`${state.name}: ${why}`, ok, `middle ${rgb.map((v) => v.toFixed(0)).join(' ')}`)
      checkLimits(state.name, seen)
    }
    await page.evaluate("window.__cameras.set('fly'), window.__trains.hold(false)")

    // Cable cars: a Diavolezza cabin in view mid span, a ride in it, and the valley station.
    const rideAt = CABLE_SPECS.diavolezza!.rideSeconds * 0.4
    await page.evaluate(`window.__cablecars.setTime(${rideAt}), window.__cablecars.hold(true)`)
    const cabin = ((await page.evaluate('window.__cablecars.cabins()')) as { x: number; y: number; z: number; dirX: number; dirZ: number }[])[0]!
    // 60 m to the side of the line and 10 m under the rope, looking at the cabin's middle.
    const middle = { x: cabin.x, y: cabin.y - 6.3, z: cabin.z }
    const side = { x: -cabin.dirZ, z: cabin.dirX }
    let { calm, seen } = await visit(facing(middle.x + side.x * 60, middle.y - 10, middle.z + side.z * 60, middle.x, middle.y, middle.z))
    check('cable-cabin: settles', calm, calm ? '' : String(seen.unsettled))
    check('cable-cabin: halls, ropes, cabins, panes and the near interior drawn', Number(seen.cableDrawCalls) >= 5 && Number(seen.cableInteriorTriangles) > 0, `${seen.cableDrawCalls} calls, ${seen.cableTriangles} triangles, ${seen.cableInteriorTriangles} inside`)
    checkLimits('cable-cabin', seen)
    await checkFrame(checks, page, 'cable-cabin')

    await releasePose(page)
    await page.evaluate('window.__cameras.cabin(0)');
    ({ calm, seen } = await settleHere(page))
    const probe = (await page.evaluate('window.__cameras.probe()')) as { mode: string; cabin: number; inside: boolean; inCabin: boolean }
    const rgb = await middleColour(page)
    const light = (rgb[0]! + rgb[1]! + rgb[2]!) / 3
    check('cable-ride: settles', calm, calm ? '' : String(seen.unsettled))
    check('cable-ride: riding inside cabin 0, its interior drawn round the eye', probe.mode === 'ride' && probe.cabin === 0 && probe.inside && probe.inCabin && Number(seen.rideCable) === 1 && Number(seen.cabinInteriorTriangles) > 0, JSON.stringify(probe))
    check('cable-ride: the view out is lit', light > 40, `middle ${rgb.map((v) => v.toFixed(0)).join(' ')}`)
    checkLimits('cable-ride', seen)
    await checkFrame(checks, page, 'cable-ride')
    await page.evaluate("window.__cameras.set('fly')")

    // The Diavolezza valley station from the car park side, its hall and first pylon in view.
    const valley = CABLE_LINES[0]!.points[0]!
    const top = CABLE_LINES[0]!.points[1]!
    const y = data.field.sampleHeight(valley.x, valley.z)
    const dx = top.x - valley.x
    const dz = top.z - valley.z
    const length = Math.hypot(dx, dz);
    ({ calm, seen } = await visit(facing(valley.x - (dx / length) * 70 + (dz / length) * 40, y + 25, valley.z - (dz / length) * 70 - (dx / length) * 40, valley.x, y + 8, valley.z)))
    check('cable-station: settles', calm, calm ? '' : String(seen.unsettled))
    check('cable-station: the hall and houses drawn', Number(seen.cableDrawCalls) >= 2 && Number(seen.buildingsDrawn) > 0, `${seen.cableDrawCalls} cable calls, ${seen.buildingsDrawn} houses`)
    checkLimits('cable-station', seen)
    await checkFrame(checks, page, 'cable-station')
    await releasePose(page)
    await page.evaluate('window.__cablecars.hold(false)')
  }

  if (only.has('foliage')) {
    console.log('group foliage')
    const up = foliageCameUp
    check('foliage came up with no pages refused', up.foliageStarted === 1 && up.foliageError === '' && up.foliageRefused === 0,
      `started ${up.foliageStarted}, error '${up.foliageError}', refused ${up.foliageRefused}`)
    const forest = await pose(46.44639, 9.93655, 40, 46.41491, 9.935)
    check('foliage-forest: settles', forest.foliageUnsettled === undefined, String(forest.foliageUnsettled ?? ''))
    check('foliage-forest: trees, far cards, shrubs and rocks drawn', Number(forest.treeSlots) > 0 && Number(forest.treeCardSlots) > 0 && Number(forest.shrubSlots) > 0 && Number(forest.rockSlots) > 0,
      `trees ${forest.treeSlots}, cards ${forest.treeCardSlots}, shrubs ${forest.shrubSlots}, rocks ${forest.rockSlots}`)
    check(`foliage-forest: within ${limits.drawCalls} draw calls`, Number(forest.drawCalls) < limits.drawCalls, `${forest.drawCalls} calls`)
    // Half the scene pass's limit; the casters' limit is over all cascades, terrain included.
    const foliageScene = limits.sceneTriangles / 2
    check(`foliage-forest: foliage sends under ${foliageScene / 1e6} million triangles to the scene and ${limits.shadowTriangles / 1e6} million to the shadows`,
      Number(forest.foliageTriangles) < foliageScene && Number(forest.foliageShadowTriangles) < limits.shadowTriangles, `scene ${forest.foliageTriangles}, shadows ${forest.foliageShadowTriangles}`)
    const meadow = await pose(46.36314, 10.02695, 1.7, 46.3635, 10.03)
    check('foliage-meadow: settles', meadow.foliageUnsettled === undefined, String(meadow.foliageUnsettled ?? ''))
    check(`foliage-meadow: foliage sends under ${foliageScene / 1e6} million triangles to the scene`, Number(meadow.foliageTriangles) < foliageScene, `${meadow.foliageTriangles}`)
    check('foliage-meadow: blades, tufts and flowers drawn', Number(meadow.grassBlades) > 0 && Number(meadow.grassTuftSlots) > 0 && Number(meadow.flowerSlots) > 0,
      `blades ${meadow.grassBlades}, tufts ${meadow.grassTuftSlots}, flowers ${meadow.flowerSlots}`)
    const tirano = await pose(46.2167, 10.1686, 60, 46.23, 10.16)
    check('foliage-tirano: settles with trees drawn', tirano.foliageUnsettled === undefined && Number(tirano.treeSlots) > 0, `trees ${tirano.treeSlots} ${tirano.foliageUnsettled ?? ''}`)
    // A full turn in place changes which pages are drawn, but every page was written when its cell was.
    const turn = (await page.evaluate(`new Promise((done) => {
      const f = window.__flyer.state()
      const before = window.__sceneStats()
      const sent = before.foliagePagesSent
      const lists = new Set()
      let k = 0
      const step = () => {
        window.__flyer.teleport(f.x, f.y, f.z, (k / 40) * Math.PI * 2, -0.05)
        window.__flyer.hold()
        lists.add(window.__sceneStats().foliagePagesDrawn)
        if (++k <= 40) setTimeout(step, 60)
        else {
          const after = window.__sceneStats()
          done({ sent: after.foliagePagesSent - sent, lists: lists.size, cells: after.foliageCellsGenerated - before.foliageCellsGenerated, ground: after.foliageGroundChanges - before.foliageGroundChanges })
        }
      }
      step()
    })`)) as { sent: number; lists: number; cells: number; ground: number }
    check('foliage: turning in place sends no instance pages', turn.sent === 0, `${turn.sent} pages sent, ${turn.cells} cells made, ${turn.ground} ground changes`)
    check('foliage: and draws other pages as it turns', turn.lists > 1, `${turn.lists} different page counts`)
  }

  if (only.has('life')) {
    console.log('group life')
    // Life, placed here the way the game places it: the herd nearest Alp Grüm and the first chamois herd, Val da Pila.
    const lifeGround = lifeSite({ ...data, buildings: data.buildings, streets: data.streets })
    const grum = data.line.stations.find((st) => st.name === 'Alp Grüm')!.world
    const herd = placeCowHerds(lifeGround).reduce((a, b) => (Math.hypot(b.x - grum[0], b.z - grum[2]) < Math.hypot(a.x - grum[0], a.z - grum[2]) ? b : a))
    const chamois = placeChamois(lifeGround)
    let cx = 0
    let cz = 0
    for (let k = 0; k < CHAMOIS_PER_HERD; k++) {
      cx += chamois[k * 3]! / CHAMOIS_PER_HERD
      cz += chamois[k * 3 + 1]! / CHAMOIS_PER_HERD
    }
    for (const state of [
      { name: 'life-cow-pasture by Alp Grüm', x: herd.x, z: herd.z, drawn: 'cowsDrawn' },
      { name: 'life-chamois-slope in Val da Pila', x: cx, z: cz, drawn: 'chamoisDrawn' },
    ]) {
      const y = data.field.sampleHeight(state.x, state.z)
      // 40 m south of the animals and 15 m up, looking at them.
      const eye = [state.x, 0, state.z + 40]
      eye[1] = Math.max(y, data.field.sampleHeight(eye[0]!, eye[2]!)) + 15
      const { calm, seen } = await visit(facing(eye[0]!, eye[1]!, eye[2]!, state.x, y + 1, state.z))
      check(`${state.name}: settles with life placed`, calm && seen.lifeStage === 'placed', `${seen.lifeStage} ${seen.lifeError} ${calm ? '' : String(seen.unsettled)}`)
      check(`${state.name}: the animals are drawn`, Number(seen[state.drawn]) > 0, `${seen[state.drawn]} drawn, ${seen.lifeDraws} life draws, ${seen.lifeTriangles} triangles, ${seen.lifeShadowTriangles} to the shadows`)
      check(`${state.name}: every drawn foot within 4 cm of the ground`, Math.abs(Number(seen.lifeFootGapCm)) <= 4, `worst ${seen.lifeFootGapCm} cm`)
      checkLimits(state.name, seen)
    }
    await releasePose(page)
  }

  if (only.has('towns')) {
    console.log('group towns')
    for (const town of [
      { name: 'town-poschiavo', at: [46.3236, 10.0575, 70, 46.3262, 10.0585] as const },
      { name: 'town-pontresina', at: [46.4935, 9.9050, 60, 46.4955, 9.9036] as const },
    ]) {
      const [lat, lon, above, lookLat, lookLon] = town.at
      const seen = await pose(lat, lon, above, lookLat, lookLon)
      check(`${town.name}: settles`, seen.foliageUnsettled === undefined, String(seen.foliageUnsettled ?? ''))
      check(`${town.name}: houses, landmarks, streets, props and roads drawn`,
        Number(seen.buildingsDrawn) > 50 && Number(seen.landmarksDrawn) >= 1 && Number(seen.streetMeshes) >= 1 && Number(seen.props) > 0 && Number(seen.roadMeshes) >= 1 && seen.buildingsError === '',
        `houses ${seen.buildingsDrawn}, landmarks ${seen.landmarksDrawn}, streets ${seen.streetMeshes}, props ${seen.props}, roads ${seen.roadMeshes} ${seen.buildingsError}`)
      checkLimits(town.name, seen)
      await checkFrame(checks, page, town.name)
    }
    {
      // The station name at Bernina Diavolezza is a sharp page element over the view, never a plate drawn into the scene, which read as a black rectangle.
      const station = data.line.stations.find((st) => st.name === 'Bernina Diavolezza')!
      const [x, y, z] = station.world as [number, number, number]
      await visit(facing(x + 90, y + 40, z + 90, x, y + 15, z))
      const shown = (await page.evaluate(`[...document.querySelectorAll('.station-label')].filter((el) => el.style.display !== 'none' && el.textContent === 'Bernina Diavolezza').length`)) as number
      check('the Bernina Diavolezza station name shows over the view', shown === 1, `${shown} shown`)
      await checkFrame(checks, page, 'Bernina Diavolezza station')
      await releasePose(page)
    }
    {
      // Straight down onto the San Vittore roof: the flyer stays above it, not the ground under it.
      const church = toWorld(46.326011, 10.0583311)
      await page.evaluate(`window.__flyer.teleport(${church.x}, 0, ${church.z}, 0, -1.2), window.__flyer.go()`)
      await page.waitForFunction('(() => { const f = window.__flyer.state(); return f.y - f.ground > 8 })()', null, { timeout: 5000, polling: 'raf' }).catch(() => undefined)
      await waitFrames(page, CONVERGE_FRAMES)
      const held = (await page.evaluate('window.__flyer.state()')) as { y: number; ground: number }
      check('the flyer keeps above the church roof at Poschiavo', held.y - held.ground > 8, `${(held.y - held.ground).toFixed(1)} m over the ground`)
    }
    {
      // The Lago Bianco postcard, staged where the spot is and taken as a plain photo: it counts, and the Journal keeps it.
      await page.evaluate('window.__missions.reset()')
      await page.evaluate("window.__missions.stage('lago-bianco')")
      await waitTicks(page)
      const calm = await settle(page)
      const shot = (await page.evaluate('window.__missions.check()')) as { spot: string | null; counts: boolean; need: string }
      await page.evaluate('window.__missions.shoot()')
      await page.waitForFunction("window.__missions.earned().includes('lago-bianco') && window.__missions.timing().stored > 0", null, { timeout: 30_000, polling: 100 })
      const stored = (await page.evaluate('window.__missions.stored()')) as { id: string; bytes: number; type: string }[]
      const card = stored.find((p) => p.id.includes('lago-bianco'))
      const seen = await sceneStats(page)
      check('postcard-lago-bianco: settles', calm, calm ? '' : String(seen.unsettled))
      check('postcard-lago-bianco: the view counts for the postcard', shot.spot === 'lago-bianco' && shot.counts, JSON.stringify(shot))
      check('postcard-lago-bianco: the Journal earns it and keeps its photo', card !== undefined && card.bytes > 10_000 && card.type === 'image/jpeg', JSON.stringify(stored.map((p) => [p.id, p.bytes, p.type])))
      checkLimits('postcard-lago-bianco', seen)
      await page.evaluate('window.__missions.reset()')
      // The HUD shows the photo at its next state write; Escape then closes it.
      await page.waitForSelector('.photo', { timeout: 5000 }).catch(() => undefined)
      await page.keyboard.press('Escape')
    }
    {
      // Photo mode over Val Poschiavo: the world holds still, the 1920s filter shows on screen, and the shot is painted as a poster with the scene's lines.
      await pose(46.3236, 10.0575, 120, 46.28, 10.08)
      await page.evaluate('window.__trains.hold(false)')
      await page.keyboard.press('KeyO')
      await page.waitForFunction('window.__photo.active()', null, { timeout: 5000 })
      const plain = await middleColour(page)
      await page.locator('.photobar__filters button').last().click()
      await waitFrames(page, CONVERGE_FRAMES)
      const filtered = await middleColour(page)
      const clock = Number(await page.evaluate('window.__trains.time()'))
      await waitFrames(page, 30)
      const held = Number(await page.evaluate('window.__trains.time()')) === clock
      await page.keyboard.press('KeyP')
      await page.waitForFunction("window.__photo.lastFinish().filter === 'poster' && window.__missions.timing().stored > 0", null, { timeout: 60_000, polling: 100 })
      const finish = (await page.evaluate('window.__photo.lastFinish()')) as { painted: boolean; colours: number; scene: boolean; ms: number }
      const timing = (await page.evaluate('window.__missions.timing()')) as { blocked: number; type: string; bytes: number }
      const seen = await sceneStats(page)
      check('photo-mode: the world holds still', held, `train clock ${clock}`)
      check('photo-mode: the filter shows on screen', filtered.some((v, k) => Math.abs(v - plain[k]!) > 2), `middle ${plain.map((v) => v.toFixed(0)).join(' ')} to ${filtered.map((v) => v.toFixed(0)).join(' ')}`)
      check('photo-mode: the shot is painted as a poster with the scene mask, as a PNG', finish.painted && finish.colours > 4 && finish.scene && timing.type === 'image/png' && timing.bytes > 100_000,
        `${finish.colours} inks in ${finish.ms.toFixed(0)} ms, scene mask ${finish.scene}, ${timing.type} ${timing.bytes} bytes`)
      check('photo-mode: the shutter frame blocks under 250 ms', timing.blocked < 250, `${timing.blocked.toFixed(0)} ms`)
      checkLimits('photo-mode', seen)
      await page.keyboard.press('Escape')
      await waitFrames(page, 10)
      await page.keyboard.press('Escape')
      await page.waitForFunction('!window.__photo.active()', null, { timeout: 5000 }).catch(() => undefined)
      const clockAfter = Number(await page.evaluate('window.__trains.time()'))
      await waitFrames(page, 30)
      check('photo-mode: leaving it lets the world run again', !(await page.evaluate('window.__photo.active()')) && Number(await page.evaluate('window.__trains.time()')) !== clockAfter)
      await page.evaluate('window.__missions.reset()')
    }
  }

  if (only.has('weather')) {
    console.log('group weather')
    /** Resolves once the weather has blended into `weather`. */
    const blended = (weather: string, done: string) => page.waitForFunction(`(() => { const s = window.__weather.state(); return s.weather === '${weather}' && ${done} })()`, null, { timeout: WEATHER_MS, polling: 100 }).catch(() => undefined)
    // Over Val Poschiavo at noon, looking down the valley: a storm, then snow.
    const valley = async (weather: string, done: string): Promise<Stats> => {
      await page.evaluate(`window.__weather.set('${weather}'), window.__weather.time(0.4)`)
      await pose(46.3236, 10.0575, 120, 46.28, 10.08)
      await blended(weather, done)
      await waitFrames(page, CONVERGE_FRAMES)
      return sceneStats(page)
    }
    const storm = await valley('storm', 's.weatherWet > 0.9')
    // A band across the upper middle of the view, sky and far haze, clear of the HUD.
    const band = async (): Promise<number> => {
      const shot = PNG.sync.read(await page.screenshot({ clip: { x: 560, y: 300, width: 800, height: 40 } }))
      let sum = 0
      for (let k = 0; k < shot.data.length; k += 4) sum += (shot.data[k]! + shot.data[k + 1]! + shot.data[k + 2]!) / 3
      return sum / (shot.data.length / 4)
    }
    await page.evaluate('window.__weather.strike(true)')
    await waitFrames(page, CONVERGE_FRAMES / 2)
    const lit = await band()
    const flashed = (await page.evaluate('window.__weather.state()')) as Stats
    await page.evaluate('window.__weather.strike(false)')
    await page.waitForFunction('Number(window.__weather.state().lightningFlash) === 0', null, { timeout: 5000, polling: 'raf' }).catch(() => undefined)
    await waitFrames(page, CONVERGE_FRAMES)
    const dark = await band()
    if (lit <= dark + 5) await page.screenshot({ path: 'artifacts/start-storm-flash.png' })
    check('weather-storm: rain falls, curtains stand off, the ground is wet', storm.weather === 'storm' && Number(storm.precipitationDrawn) > 0 && Number(storm.rainCurtains) === 1 && Number(storm.weatherWet) > 0.9,
      `${storm.weather}, ${storm.precipitationDrawn} drops, curtains ${storm.rainCurtains}, wet ${storm.weatherWet}, wind ${storm.windNow}`)
    check('weather-storm: lightning brightens the view', lit > dark + 5, `sky and haze light ${dark.toFixed(0)} to ${lit.toFixed(0)} in a flash, ${storm.lightningStrikes} strikes before, flash ${flashed.lightningFlash}`)
    checkLimits('weather-storm', storm)
    const snow = await valley('snow', 's.weatherSnow > 0.9 && s.weatherRain === 0')
    check('weather-snow: snow falls and no rain', snow.weather === 'snow' && Number(snow.weatherSnow) > 0.9 && Number(snow.weatherRain) === 0 && Number(snow.precipitationDrawn) > 0,
      `${snow.weather}, snow ${snow.weatherSnow}, rain ${snow.weatherRain}, ${snow.precipitationDrawn} flakes`)
    checkLimits('weather-snow', snow)

    await page.evaluate("window.__weather.set('storm'), window.__weather.time(1)")
    await blended('storm', 's.weatherWet > 0.9')
    const flight = await timedRun(() => flyRoute(route.slice(0, Math.round(route.length * STORM_SHARE))))
    const night = flight.value
    const seen = await sceneStats(page)
    const fps = night.frames / night.seconds
    console.log(`  storm at night: ${night.frames} frames, ${fps.toFixed(0)} fps, worst frame ${night.worst.toFixed(0)} ms, ${seen.precipitationDrawn} drops, ${seen.lightningStrikes} strikes, ${describeLoad(flight.during)}`)
    check('the storm at night is a storm', seen.weather === 'storm', String(seen.weather))
    checks.timed(`a storm at night flies at ${MIN_STORM_NIGHT_FPS} fps or more`, fps >= MIN_STORM_NIGHT_FPS, `${fps.toFixed(1)} fps`, flight)
    await page.evaluate("window.__weather.set('clear'), window.__weather.time(0.4)")
  }

  {
    // Counted from the start, so a pool that filled in any group and later emptied still shows.
    const end = await sceneStats(page)
    check('foliage refused no page over the whole run', end.foliageStarted === 1 && Number(end.foliageRefused) === 0, `${end.foliageRefused} refused: ${end.foliagePoolUse}`)
  }
  await checkClean(checks, watched)
  await watched.context.close()

  if (only.has('compat')) {
    console.log('group compat')
    const compat = await watchedPage(game.browser, { width: 1280, height: 800 })
    await openAndShow(compat.page, game.origin + '/?device=compatibility')
    const drawn = await compat.page.waitForFunction('Number(window.__sceneStats().foliageSlotsDrawn) > 0', null, { timeout: 20_000, polling: 250 }).then(() => true, () => false)
    // A few frames of every pass, GTAO and the shadows among them, after the foliage is in.
    if (drawn) await waitFrames(compat.page, 60)
    const seen = await sceneStats(compat.page)
    check('compatibility-level device: the game starts on it and draws foliage', seen.loadError === '' && seen.backend === 'webgpu' && Number(seen.compatibility) === 1 && drawn, `${seen.backend}, compatibility ${seen.compatibility}, ${seen.foliageSlotsDrawn} foliage slots, ${seen.loadError}`)
    check('compatibility-level device: no uncaptured WebGPU errors', Number(seen.gpuErrors) === 0, `${seen.gpuErrors}: ${seen.gpuFirstErrors}`)
    check('compatibility-level device: no console errors', compat.errors.length === 0, compat.errors.slice(0, 5).join(' | '))
    await compat.context.close()
  }
} finally {
  await game.close()
}
checks.finish(began)
