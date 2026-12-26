import {
  BoxGeometry,
  Color,
  DirectionalLight,
  Euler,
  FogExp2,
  HemisphereLight,
  Mesh,
  PerspectiveCamera,
  PlaneGeometry,
  Raycaster,
  NoToneMapping,
  Scene,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
  type InstancedMesh,
  type Light,
  type Object3D,
  type ShaderMaterial,
  type Texture,
} from 'three'
import { aheadOf, type AheadHit } from './ahead'
import { makeFlatShaded } from './geometry'
import { Tunnels, TUNNEL_NEAR } from './tunnels'
import { portalFaces } from '../engine/track/portal-faces'
import { createToonMaterial, disposeLook, disposeSharedMaterials, lookUniforms, skyUniforms, updateLook, warmMaterials } from './materials'
import { FinishPass } from './finish'
import { Ultra } from './ultra'
import { formatUltraParts, renderPlan, shaftStrength, type ShaftLight, type UltraParts } from '../engine/render-plan'
import { disposeModelLoader } from './models'
import { createModelReview, type ModelReview } from './models/review'
import { readOptions, type SceneOptions } from './options'
import { palette } from '../engine/palette'
import { levelSettings, PerformanceGovernor, pixelRatioCap } from './performance'
import { FrameCap, PHONE_FRAME_MS } from './frame-cap'
import { createSky } from './sky'
import { FEEL, Flight, flightPreset, flightStart, isFlightPreset, type FlightPreset } from '../engine/flight'
import { toWorld, WORLD } from '../engine/geo'
import { isWorldPreset, presetCamera, WORLD_PRESETS } from './presets'
import { getActiveHeightfield, levelHeight, sampleHeight } from '../engine/terrain/heightfield'
import { LOD_STEPS } from '../engine/terrain/chunk-build'
import { patchSurfaceAt } from './terrain/detail'
import { createWorld, type World, type WorldStart } from './world'
import type { WorldData } from '../engine/world-data'
import { MAP_TRAINS, mapLive, state, type CameraName, type QualityLevel, type Season, type Weather } from '../engine/api/state'
import { disposeTrainModels, loadTrainModels, MAX_CARS, Trains } from './train'
import { createLetteringTexture } from '../engine/systems/trains/lettering-canvas'
import { Cameras } from './cameras'
import { Ground } from '../engine/systems/cameras/chase'
import { IntroPath } from '../engine/systems/cameras/intro'
import { NEAR_AIR, nearPlaneFor } from './water'
import { dayTimeOf } from '../engine/weather/daylight'
import { Atmosphere } from './weather'
import { readWindFxOn, writeWindFxOn } from '../data/wind-fx'
import type { Engine, EngineCommand, EngineStart } from '../engine/api/commands'

/** Direction the painted clouds and their shadows drift toward, unit x and z: from the south-west, the prevailing wind over the pass. */
const CLOUD_WIND_X = 0.8
/** Metres. In the air the near plane sits 2 m out, to keep depth precision a kilometre away, and comes in over water (`nearPlaneFor`). */
const AIR_NEAR = NEAR_AIR
const AIR_FAR = 60000
const UNDERWATER_NEAR = 0.15
const UNDERWATER_FAR = 1500
const CLOUD_WIND_Z = -0.6


const INTRO_PRESET = 'brusio'

/** Milliseconds after the first frame the loading screen waits at most for the opening view. */
const START_WAIT_MS = 15_000
/** Frames drawn under the loading screen after the shaders are linked, which upload what the first draw of each object sends. */
const START_DRAWN_FRAMES = 4
/** Milliseconds between links of the programs built so far, while the start is built. */
const START_COMPILE_EVERY_MS = 700
/** Share of the start's preparation reached by its first frame, and by the end of building the view; linking shaders and the drawn frames are the rest. */
const START_LOAD_SHARE = 0.45
const START_BUILD_SHARE = 0.85
/** Milliseconds over which the share before the first frame fills, as one minus e to the minus time over this. */
const START_LOAD_MS = 2500

const GROUND_SIZE = 8000
const CUBE_SIZE = 8

/**
 * Fog density for the real world. At 10 km, about the nearest the box edge
 * gets to any review camera, it leaves 30 % of the colour; at 3 km, 90 %.
 */
const WORLD_FOG_DENSITY = 0.00011

/** Puts a flat-sided model's top and one side on the lit toon step and the face toward the camera on the shaded one. */
const SUN_REVIEW = new Vector3(0.55, 0.78, -0.3)

declare global {
  interface Window {
    __sceneReady?: boolean
    __sceneStats?: () => Record<string, number | string>
    /** A review shot waits for it, so the picture does not depend on timing. */
    __sceneSettled?: boolean
    __readyResources?: string[]
    /** Moves the loaded world to the shot `search` describes without reloading, and clears the two ready flags. */
    __setShot?: (search: string) => void
    __measureFrames?: (
      seconds: number,
    ) => Promise<{
      frames: number
      longestFrameMs: number
      longestWorkMs: number
      longestRenderMs: number
      longestTaskMs?: number
    }>
    __drawnGround?: (x: number, z: number) => { y: number; lod: number; patch: boolean } | null
    /** What the world pass draws first along a grid of rays across the middle of the view, out to `range` metres. */
    __ahead?: (range: number) => { near: number; hits: AheadHit[] }
    /** `?record=1` only: the video recorder's camera, sky and cable car controls. */
    __record?: {
      /** Holds the flight camera at this pose every frame, or lets go with null. */
      pose(pose: RecordPose | null): void
      /** Multiplies the time step the clouds and the sky's look take, for a time-lapse. */
      skyRate(rate: number): void
      /** Sets the light dial, 0 dawn to 1 night. */
      dayTime(dayTime: number): void
      /** Sets the cable cars' line clock, seconds. */
      cableTime(seconds: number): void
    }
    __intro?: { phase(): string; time(): number; start(): void; play(): void; skip(): void }
    __flyAcross?: (
      seconds: number,
    ) => Promise<{
      frames: number
      longestFrameMs: number
      longestWorkMs: number
      longestRenderMs: number
      longestTaskMs?: number
    }>
  }
}

/** A camera pose for the video recorder. Angles in radians as the flyer's, velocity in m/s, field of view in degrees. */
export interface RecordPose {
  x: number
  y: number
  z: number
  heading: number
  pitch: number
  bank: number
  fov: number
  vx: number
  vy: number
  vz: number
}

function flyingStart(preset: string, pose: FlightPreset | null): WorldStart {
  const chosen = pose ?? flightPreset(isFlightPreset(preset) ? preset : 'lagobianco')
  const focus = toWorld(chosen.lat, chosen.lon)
  return {
    focus: { x: focus.x, z: focus.z },
    camera(data: WorldData) {
      const start = flightStart(chosen, (x, z) => data.field.sampleHeight(x, z))
      const points = data.line.points
      let nearest = 0
      let nearestD = Infinity
      for (let i = 0; i < data.line.chainages.length; i++) {
        const d = Math.hypot(points[i * 3]! - start.x, points[i * 3 + 2]! - start.z)
        if (d < nearestD) {
          nearestD = d
          nearest = i
        }
      }
      return {
        position: new Vector3(start.x, start.y, start.z),
        target: new Vector3(start.lookX, start.lookY, start.lookZ),
        chainage: data.line.chainages[nearest]!,
      }
    },
  }
}

function isMobile(): boolean {
  return matchMedia('(pointer: coarse)').matches && matchMedia('(max-width: 1024px)').matches
}

/** Call `dispose()` before the canvas is removed. */
export function startEngine(canvas: HTMLCanvasElement, start: EngineStart = {}): Engine {
  // The shots script reads every fetch before the first frame from resource
  // timing; the default buffer of 250 entries is too small under `nuxt dev`.
  performance.setResourceTimingBufferSize(2000)
  const options: SceneOptions = readOptions(location.search)
  const mobile = isMobile()
  const introWanted = start.intro === true || options.introAt !== null
  // The first flight starts over the Brusio spiral, so the world loads there
  // first, unless the URL named a place to load.
  if (introWanted && !new URLSearchParams(location.search).has('preset')) options.preset = INTRO_PRESET

  state.camera = options.camera

  const renderer = new WebGLRenderer({
    canvas,
    // A tile-based phone GPU resolves 4x MSAA on chip, so it costs little
    // memory traffic there, and without it every tree and wire edge crawls.
    // `?aa=0` turns it off, for before and after timings on a device.
    antialias: new URLSearchParams(location.search).get('aa') !== '0',
    alpha: false,
    powerPreference: 'high-performance',
    // Test scripts read the pixels after the frame is shown. The photo missions
    // read them in the frame itself, so players skip the copy this forces.
    preserveDrawingBuffer: navigator.webdriver === true,
  })
  const gl = renderer.getContext()
  state.msaaSamples = gl.getContextAttributes()?.antialias ? (gl.getParameter(gl.SAMPLES) as number) : 0
  const multisampled = state.msaaSamples > 0
  renderer.outputColorSpace = SRGBColorSpace
  // The palette gives exact hex values; a filmic curve would shift every one of them.
  renderer.toneMapping = NoToneMapping
  renderer.shadowMap.enabled = false

  const scene = new Scene()
  const airFog = new Color()
  const fogColor = new Color()
  // Sized for the 8 km placeholder ground, so its edge dissolves into the sky.
  scene.fog = new FogExp2(airFog.getHex(), 0.0007)
  scene.background = fogColor

  const camera = new PerspectiveCamera(60, 1, 0.5, 80000)
  camera.position.set(0, 14, 42)
  camera.lookAt(0, CUBE_SIZE * 0.75, 0)

  const sky = createSky()
  scene.add(sky)

  // A two-step toon ramp needs headroom: at higher intensities the shaded step
  // also clips to white and every facet reads as one flat colour.
  const sun = new DirectionalLight()
  scene.add(sun)
  const hemisphere = new HemisphereLight()
  scene.add(hemisphere)
  const atmosphere = new Atmosphere(
    { sun, hemisphere, sky, fog: airFog },
    options.dayTime ?? dayTimeOf(options.time),
    options.weather,
    mobile,
    options.living && options.preset !== 'model',
  )
  // Once, so the first frame and the world's first bake see the light.
  atmosphere.frame(0, 0.001, 1, 0)
  fogColor.copy(airFog)
  ;(scene.fog as FogExp2 | null)?.color.copy(airFog)
  if (options.preset === 'model') sun.position.copy(SUN_REVIEW).normalize().multiplyScalar(10000)
  scene.add(atmosphere.group)
  atmosphere.setSeason(options.season ?? start.season ?? 'summer')
  // A pinned review shot follows its URL, whatever this browser stored.
  state.windFx = options.pinned ? options.windFx : readWindFxOn()

  // The model review preset shows one model and its own ground, so the
  // placeholder world is skipped there entirely.
  const reviewing = options.preset === 'model'
  // Every camera flies: the train, ride and cinematic cameras carry the flyer.
  const flying = !reviewing && (isFlightPreset(options.preset) || isWorldPreset(options.preset))
  // `?view=aerial|track|station` starts the flyer at a review camera.
  const reviewView = flying && options.worldViewSet && isWorldPreset(options.preset)
  const inWorld = !reviewing && (flying || isWorldPreset(options.preset))
  let flight: Flight | null = null
  let disposed = false
  let cube: Mesh | null = null
  let review: ModelReview | null = null
  let world: World | null = null
  let trains: Trains | null = null
  let tunnels: Tunnels | null = null
  const tunnelDaylight = new Color()
  let cameras: Cameras | null = null
  let intro: IntroPath | null = null
  let mouseCaptureOn = start.mouseCapture === true
  // Only true once the content the preset asked for is actually on screen.
  // `window.__sceneReady` waits on it, or a shot would catch an empty frame
  // while the model is still downloading.
  let contentReady = !reviewing && !inWorld
  // A player's start, the first flight's too, keeps the loading screen up after the first frame
  // until the opening view is built and every shader in the scene is compiled, so the first
  // seconds run smooth. A review shot has waits of its own.
  const holdStart = inWorld && !options.pinned
  state.startHeld = holdStart
  state.startProgress = 0
  // Reading every program's logs at its first use waits on the driver each time, which
  // under the loading screen costs about a second; `checkLinks` checks the programs instead.
  if (holdStart) renderer.debug.checkShaderErrors = false
  let loadError: string | null = null

  if (reviewing) {
    createModelReview(options.model, options.view, camera)
      .then((built) => {
        if (disposed) {
          built.dispose()
          return
        }
        review = built
        scene.add(built.group)
        contentReady = true
      })
      .catch((error: unknown) => {
        loadError = error instanceof Error ? error.message : String(error)
        console.error(`model review failed for "${options.model}": ${loadError}`)
        contentReady = true
      })
  } else if (inWorld) {
    // The near plane moves out to 2 m to keep depth precision a kilometre away, where
    // the ballast meets the terrain.
    camera.near = AIR_NEAR
    camera.far = AIR_FAR
    camera.updateProjectionMatrix()
    ;(scene.fog as FogExp2).density = WORLD_FOG_DENSITY
    Promise.all([
      createWorld(options.preset, options.worldView, atmosphere.light.sun.clone(), flying && !reviewView ? flyingStart(options.preset, options.pose) : undefined, multisampled, holdStart),
      loadTrainModels(createLetteringTexture()),
    ])
      .then(([built, trainModels]) => {
        // The page may have gone while the world loaded (navigation, hot
        // reload). Then the world is torn down here, workers and streaming
        // included, and no flight, listener or window hook is created.
        if (disposed) {
          built.dispose()
          disposeTrainModels(trainModels)
          return
        }
        world = built
        built.setHurry(holdStart)
        built.water.setLowDetail(levelSettings(state.quality, mobile).rippleLayers === 1)
        built.setDetailQuality(governor.current.detail, mobile)
        atmosphere.attachWorld(built)
        scene.add(built.group)
        camera.position.copy(built.view.position)
        camera.lookAt(built.view.target)
        if (flying) {
          flight = new Flight(canvas, floorAt, { half: built.data.field.half })
          flight.flyer.setWater((x, z) => built.water.surfaceAt(x, z))
          flight.holding = options.pinned || holdStart
          flight.setMouseCapture(mouseCaptureOn)
          atmosphere.attachFlyer(flight.flyer)
          const opening = options.pose ? undefined : flightPreset(options.preset).throttle
          if (opening !== undefined) flight.flyer.throttle = opening
          const start = flightStart(options.pose ?? flightPreset(options.preset), sampleHeight)
          flight.flyer.teleport(start.x, start.y, start.z, start.heading, start.pitch)
          if (reviewView) {
            const v = built.view
            const dx = v.target.x - v.position.x
            const dz = v.target.z - v.position.z
            const pitch = Math.atan2(v.target.y - v.position.y, Math.hypot(dx, dz))
            flight.flyer.teleport(v.position.x, v.position.y, v.position.z, Math.atan2(-dx, -dz), pitch)
          }
          flight.update(0, camera, performance.now())
        }
        // Without `?trainTime=` the timetable starts with train 0 where the
        // opening view looks, or where the preset names, so every preset has
        // a train in view. A review render holds the clock.
        const look = flying && !reviewView ? flightStart(options.pose ?? flightPreset(options.preset), sampleHeight) : null
        const from = look ? new Vector3(look.x, look.y, look.z) : built.view.position
        const to = look ? new Vector3(look.lookX, look.lookY, look.lookZ) : built.view.target
        const line = built.data.line
        const placed = look && !options.pose ? flightPreset(options.preset).train : undefined
        trains = new Trains(
          trainModels,
          line,
          options.trainTime ?? (placed ? Trains.timeOnArc(line, placed.arc, placed.direction) : Trains.timeInView(line, from, to, sampleHeight)),
        )
        trains.holding = options.pinned || holdStart
        tunnels = new Tunnels(line, portalFaces(line, built.data.field), sampleHeight)
        scene.add(tunnels.group)
        const tube = tunnels
        trains.daylightAt = (arc) => tube.daylightAtArc(arc)
        trains.setSeason(state.season)
        const range = levelSettings(state.quality, mobile).interiorRange
        trains.setInteriorRange(range)
        trains.installDebugHook()
        atmosphere.attachTrains(trains)
        scene.add(trains.group)
        if (options.trainView !== null) {
          const view = trains.viewFrom(options.trainView, sampleHeight)
          const dx = view.target.x - view.position.x
          const dz = view.target.z - view.position.z
          const pitch = Math.atan2(view.target.y - view.position.y, Math.hypot(dx, dz))
          if (flight) {
            flight.flyer.teleport(view.position.x, view.position.y, view.position.z, Math.atan2(-dx, -dz), pitch)
            flight.update(0, camera, performance.now())
          } else {
            camera.position.copy(view.position)
            camera.lookAt(view.target)
          }
        }
        if (flight) {
          // Read through `built.data` each time: the forest mask arrives after the cameras.
          const data = built.data
          cameras = new Cameras(camera, canvas, flight, trains, sampleHeight, { sun, sky: hemisphere }, options.camera, (x, z) => data.forest.coverage(x, z), options.look, options.rideUnit !== null && options.rideCar !== null ? { unit: options.rideUnit, car: options.rideCar } : null)
          cameras.update(0, performance.now())
        }
        if (introWanted) startIntro(options.introAt, true)
        camera.updateMatrixWorld()
        built.update(camera, flight?.flyer.position)
        tunnels?.update(camera.position)
        contentReady = true
      })
      .catch((error: unknown) => {
        if (disposed) return
        loadError = error instanceof Error ? error.message : String(error)
        console.error(`world failed for "${options.preset}": ${loadError}`)
        contentReady = true
      })
  } else {
    const groundGeometry = makeFlatShaded(new PlaneGeometry(GROUND_SIZE, GROUND_SIZE, 1, 1))
    groundGeometry.rotateX(-Math.PI / 2)
    const groundMaterial = createToonMaterial({
      color: palette.meadow,
      noise: 0.05,
      name: 'placeholder-ground',
    })
    const ground = new Mesh(groundGeometry, groundMaterial)
    ground.name = 'placeholder-ground'
    scene.add(ground)

    const cubeGeometry = makeFlatShaded(new BoxGeometry(CUBE_SIZE, CUBE_SIZE, CUBE_SIZE))
    const cubeMaterial = createToonMaterial({
      color: palette.rhbRed,
      noise: 0.03,
      name: 'placeholder-cube',
    })
    cube = new Mesh(cubeGeometry, cubeMaterial)
    cube.name = 'placeholder-cube'
    cube.position.set(0, CUBE_SIZE * 0.75, 0)
    cube.rotation.set(0.35, 0.6, 0.12)
    scene.add(cube)
  }

  if (typeof renderer.initTexture === 'function') warmMaterials(renderer)

  const governor = new PerformanceGovernor(mobile)
  // A phone that cannot hold 60 fps looks smoother at an even 30 than wandering between 23 and 29,
  // and runs cooler. `?cap=0` lifts the cap, for before and after timings on a device.
  const frameCap = mobile && new URLSearchParams(location.search).get('cap') !== '0' ? new FrameCap(PHONE_FRAME_MS) : null
  if (frameCap) governor.capFrames(frameCap.interval)
  // High quality on a desktop only; phones and lower levels bake the grade
  // into their materials instead (`materials/look.ts`).
  const finish = mobile ? null : new FinishPass(2)
  const shaftLight: ShaftLight = { sunY: 1, night: 0, sun: 1, wet: 0 }
  const ultra = mobile ? null : new Ultra(renderer, sun, 2, sampleHeight)
  const bufferSize = new Vector2()
  if (options.pinned) {
    // A review render must look the same on every machine, so neither dial is
    // allowed to follow whatever frame rate the renderer happens to reach.
    governor.pin(options.quality ?? 'high', options.scale ?? 1)
  } else if (options.quality) {
    governor.lockQuality(options.quality)
  }
  state.ultraAvailable = !mobile
  if (start.ultra) setUltraParts(start.ultra.parts)
  if (options.ultraParts) setUltraParts(options.ultraParts)
  if (options.quality) state.ultra = options.ultra && !mobile
  else if (!options.pinned && start.ultra?.on && !mobile) {
    governor.lockQuality('high')
    state.ultra = true
  }
  state.quality = governor.current.quality
  state.detailLevel = governor.current.detail
  state.qualityAuto = governor.current.auto
  state.renderScale = governor.current.renderScale

  function setUltraParts(parts: Partial<UltraParts>): void {
    if (parts.shadows !== undefined) state.ultraShadows = parts.shadows
    if (parts.ao !== undefined) state.ultraAO = parts.ao
    if (parts.tone !== undefined) state.ultraTone = parts.tone
  }
  const chosenParts: Readonly<UltraParts> = {
    get shadows() { return state.ultraShadows },
    get ao() { return state.ultraAO },
    get tone() { return state.ultraTone },
  }
  const planned = renderPlan(mobile, 'low', false, chosenParts)
  function currentPlan() {
    return renderPlan(mobile, governor.current.quality, state.ultra, chosenParts, planned)
  }

  const ratioCap = pixelRatioCap()
  let renderScale = governor.current.renderScale
  let cssWidth = 0
  let cssHeight = 0

  function pixelSize(): number {
    const height = Math.max(cssHeight * renderer.getPixelRatio(), 1)
    return (2 * Math.tan((camera.fov * Math.PI) / 360)) / height
  }

  function resize(): void {
    const parent = canvas.parentElement
    cssWidth = parent?.clientWidth || innerWidth
    cssHeight = parent?.clientHeight || innerHeight
    camera.aspect = cssWidth / Math.max(cssHeight, 1)
    camera.updateProjectionMatrix()
    renderer.setPixelRatio(Math.min(devicePixelRatio, ratioCap) * renderScale)
    renderer.setSize(cssWidth, cssHeight, true)
  }

  resize()
  addEventListener('resize', resize)

  const groundPoint = new Vector3()
  const attitude = new Euler()

  /** The ground as the terrain chunk under (x, z) draws it, which a far or still loading chunk draws coarser. */
  function drawnGround(x: number, z: number): number {
    const lod = world ? world.terrain.lodAt(x, z) : 0
    if (lod <= 0) return sampleHeight(x, z)
    // A detail patch hides the coarse chunk under it and is drawn on the full grid.
    const field = getActiveHeightfield()
    if (field.detail?.covers(field.pixelX(x), field.pixelZ(z))) return sampleHeight(x, z)
    return levelHeight(field, x, z, LOD_STEPS[lod] ?? 1)
  }

  function floorAt(x: number, z: number): number {
    return sampleHeight(x, z)
  }
  function startIntro(at: number | null, prompt: boolean): void {
    if (!cameras || !trains || !world) return
    if (!intro) {
      const data = world.data
      intro = new IntroPath(trains.frame, trains.table, new Ground(floorAt, (x, z) => data.forest.coverage(x, z)), BRUSIO)
    }
    const built = world
    // The first flight plays over the view the loading screen waited for; a replay waits for its own.
    cameras.startIntro(intro, at, () => (holdStart && prompt ? state.ready : built.settled()), prompt)
  }

  let paused = false
  const frameReaders: ((canvas: HTMLCanvasElement) => void)[] = []
  let mapLiveOn = false

  function writeMapLive(): void {
    attitude.setFromQuaternion(camera.quaternion, 'YXZ')
    mapLive.player[0] = camera.position.x
    mapLive.player[1] = camera.position.z
    mapLive.player[2] = -attitude.y
    if (trains) {
      const c = trains.carCentres
      let n = 0
      for (let t = 0; t < trains.positions.length && n < MAP_TRAINS; t++) {
        const pos = trains.positions[t]!
        if (!pos.active) continue
        const cars = trains.cars[t]!.length
        const o = t * MAX_CARS * 3
        // The first car leads when the consist faces the way it runs.
        const way = pos.facing * pos.direction
        const dx = (c[o]! - c[o + (cars - 1) * 3]!) * way
        const dz = (c[o + 2]! - c[o + (cars - 1) * 3 + 2]!) * way
        const length = Math.hypot(dx, dz) || 1
        mapLive.trains[n * 4] = c[o + 3]!
        mapLive.trains[n * 4 + 1] = c[o + 5]!
        mapLive.trains[n * 4 + 2] = dx / length
        mapLive.trains[n * 4 + 3] = dz / length
        n++
      }
      mapLive.trainCount = n
    }
    mapLive.cabinCount = 0
    mapLive.serial++
  }

  let lastTime = performance.now()
  let waterNow = lastTime
  let statsAccumulator = 0
  let reshot = false
  let settleHold = 0
  let recordPose: RecordPose | null = null
  let skyRate = 1

  /** Puts the flyer and the flight camera at the recorder's pose; the velocity feeds the HUD and the speed streaks. */
  function holdRecordPose(pose: RecordPose): void {
    const flyer = flight!.flyer
    flyer.position.set(pose.x, pose.y, pose.z)
    flyer.velocity.set(pose.vx, pose.vy, pose.vz)
    flyer.heading = pose.heading
    flyer.pitch = pose.pitch
    flyer.bank = pose.bank
    flyer.speed = Math.hypot(pose.vx, pose.vz)
    flyer.height = pose.y - sampleHeight(pose.x, pose.z)
    flight!.holding = false
    camera.position.copy(flyer.position)
    camera.rotation.set(pose.pitch, pose.heading, pose.bank, 'YXZ')
    if (camera.fov !== pose.fov) {
      camera.fov = pose.fov
      camera.updateProjectionMatrix()
    }
    camera.updateMatrixWorld()
  }


  let firstFrameDrawn = false
  let startWaitFrom = 0
  let startWaitMost = 1
  let startStage: 'build' | 'compile' | 'draw' | 'done' = 'build'
  let startFramesLeft = START_DRAWN_FRAMES
  let compiledAt = 0

  /** Steps the start's preparation once per frame and says when the game may show. */
  function startPrepared(now: number): boolean {
    if (!holdStart || !world) return true
    if (startStage === 'build') {
      const waits = world.startWaits().length
      startWaitMost = Math.max(startWaitMost, waits)
      state.startProgress = Math.max(state.startProgress, START_LOAD_SHARE + (START_BUILD_SHARE - START_LOAD_SHARE) * (1 - waits / startWaitMost))
      if (waits > 0 && now - startWaitFrom < START_WAIT_MS) {
        // The driver links what was built so far while the rest is built.
        if (now - compiledAt > START_COMPILE_EVERY_MS) {
          compiledAt = now
          void compileScene()
        }
        return false
      }
      startStage = 'compile'
      state.startProgress = START_BUILD_SHARE
      performance.mark('start built')
      precompile().then(() => {
        performance.mark('start compiled')
        startStage = 'draw'
      })
    }
    if (startStage === 'compile') return false
    if (startStage === 'draw' && startFramesLeft-- > 0) {
      state.startProgress = START_BUILD_SHARE + (1 - START_BUILD_SHARE) * (1 - startFramesLeft / START_DRAWN_FRAMES)
      return false
    }
    startStage = 'done'
    return true
  }

  /**
   * Links every shader program the scene holds, trains, interiors, tunnels and all, and
   * uploads their textures, for each target the frame draws into, so none waits on the
   * driver in the frame that first shows it.
   */
  async function precompile(): Promise<void> {
    const textures = new Set<Texture>()
    const collect = (value: unknown) => {
      if (value && (value as Texture).isTexture) textures.add(value as Texture)
    }
    scene.traverse((object) => {
      const material = (object as Mesh).material
      if (!material) return
      for (const m of Array.isArray(material) ? material : [material]) {
        for (const value of Object.values(m)) collect(value)
        const uniforms = (m as ShaderMaterial).uniforms
        if (uniforms) for (const uniform of Object.values(uniforms)) collect(uniform.value)
      }
    })
    for (const texture of textures) if (texture.image && !texture.isRenderTargetTexture) renderer.initTexture(texture)
    await compileScene()
    checkLinks()
    const before = renderer.getRenderTarget()
    // One draw of everything, hidden and out of view too, into the covered canvas, sends every
    // mesh's buffers to the GPU and lets the driver finish its own compiles for the canvas's
    // state now, rather than when a train or a cabin first comes near. Lights keep their
    // state, as another light count would need other programs.
    const shown: Object3D[] = []
    const unculled: Object3D[] = []
    // An empty instanced mesh draws no instance, which a driver may skip, so it gets one.
    const emptied: InstancedMesh[] = []
    scene.traverse((object) => {
      if ((object as Light).isLight) return
      if (!object.visible) {
        object.visible = true
        shown.push(object)
      }
      if (object.frustumCulled) {
        object.frustumCulled = false
        unculled.push(object)
      }
      const instanced = object as InstancedMesh
      if (instanced.isInstancedMesh && instanced.count === 0) {
        instanced.count = 1
        emptied.push(instanced)
      }
    })
    renderer.setRenderTarget(null)
    renderer.render(scene, camera)
    renderer.setRenderTarget(before)
    for (const object of shown) object.visible = false
    for (const object of unculled) object.frustumCulled = true
    for (const mesh of emptied) mesh.count = 0
  }

  /**
   * Links the programs of everything in the scene without waiting on the driver. A program
   * drawn into a target writes linear colour, so it differs from the one drawn to the
   * screen; High's finishing pass and the lake reflection both draw into one.
   */
  async function compileScene(): Promise<void> {
    const offscreen = new WebGLRenderTarget(1, 1)
    const before = renderer.getRenderTarget()
    const pending: Promise<unknown>[] = []
    for (const target of [null, offscreen]) {
      renderer.setRenderTarget(target)
      pending.push(renderer.compileAsync(scene, camera))
    }
    renderer.setRenderTarget(before)
    await Promise.all(pending)
    offscreen.dispose()
  }

  /** Logs each program that failed to link, for when three's own check at first use is off. */
  function checkLinks(): void {
    for (const program of renderer.info.programs ?? []) {
      const linked = program.program as WebGLProgram
      if (gl.getProgramParameter(linked, gl.LINK_STATUS)) continue
      console.error(`shader program ${program.name} failed to link: ${gl.getProgramInfoLog(linked) ?? ''}`)
    }
  }

  function frame(now: number): void {
    if (frameCap && !frameCap.due(now)) return
    const workStart = performance.now()
    const rawDelta = now - lastTime
    const delta = Math.min(rawDelta, 100)
    lastTime = now
    if (probe) stepProbe(now, rawDelta)
    // The flyer gets the real frame time up to 250 ms, not the 100 ms cap: it sub-steps,
    // so on a slow renderer it keeps close to wall-clock speed.
    const still = paused
    const stepped = still ? 0 : Math.min(rawDelta, 250) / 1000
    const worldDelta = still ? 0 : delta
    if (!cameras) flight?.update(stepped, camera, now)
    trains?.update(stepped, camera)
    cameras?.update(stepped, now)
    if (recordPose && flight && state.camera === 'fly') holdRecordPose(recordPose)
    if (mapLiveOn) writeMapLive()

    if (cube) {
      cube.rotation.y += delta * 0.0006
      cube.rotation.x += delta * 0.00025
    }

    // The day stands still under the loading screen, so the sun the terrain was built for holds.
    atmosphere.frame(holdStart && !state.ready ? 0 : worldDelta / 1000, pixelSize(), renderer.getPixelRatio(), world ? world.water.underwater : 0)

    // The dome's radius is the far plane, so it has to travel with the camera
    // or its far side is clipped once the flyer leaves the origin.
    sky.position.copy(camera.position)
    // A frame that also runs the 5 Hz update gets no staged work, so the two
    // never land in the same frame.
    waterNow += worldDelta
    // While the start is built under the loading screen, every frame also runs the 5 Hz update.
    const building = holdStart && !state.ready
    world?.frame(camera, !building && statsAccumulator + delta >= 200 ? 0 : undefined, waterNow)
    if (world) {
      // Under water the fog closes in to the water's own colour and the sky
      // goes; no post-processing pass, the fog reaches every material.
      const water = world.water
      const fog = scene.fog as FogExp2
      fog.color.copy(airFog)
      const airDensity = WORLD_FOG_DENSITY * atmosphere.fogFactor
      fog.density = airDensity
      if (water.underwater > 0) {
        fog.color.lerp(water.underwaterColor, water.underwater)
        fog.density += (water.underwaterDensity - airDensity) * water.underwater
      }
      fogColor.copy(fog.color)
      sky.visible = water.underwater < 0.5
      const under = water.underwater > 0.5
      if (state.underwater !== water.diving) state.underwater = water.diving
      // Under water the fog ends the view within metres, so the near plane can
      // come in close enough for the bed, plants and fish right at the eye.
      let near = Math.round((under ? Math.min(UNDERWATER_NEAR, nearPlaneFor(water.clearance)) : nearPlaneFor(water.clearance)) * 100) / 100
      // A tunnel wall can be a metre from the eye.
      if (tunnels?.rider.inside) near = Math.min(near, TUNNEL_NEAR)
      if (camera.near !== near) {
        camera.near = near
        camera.far = under ? UNDERWATER_FAR : AIR_FAR
        camera.updateProjectionMatrix()
      }
    }
    if (tunnels) {
      tunnelDaylight.copy(atmosphere.light.fogLinear).multiplyScalar(1.1)
      tunnels.frame(worldDelta / 1000, camera.position, trains, tunnelDaylight, options.pinned)
      lookUniforms.uLookExposure.value = tunnels.rider.exposure
    }
    const finishing = finish !== null && governor.current.quality === 'high'
    const plan = currentPlan()
    renderer.getDrawingBufferSize(bufferSize)
    lookUniforms.uLookCloudDetail.value = mobile || governor.current.quality === 'low' ? 0 : 1
    updateLook(
      atmosphere.light,
      (worldDelta * skyRate) / 1000,
      state.dayTime,
      atmosphere.fogFactor,
      world ? world.water.underwater : 0,
      finishing,
      bufferSize.x,
      bufferSize.y,
      WORLD.elevationOffset,
      CLOUD_WIND_X,
      CLOUD_WIND_Z,
    )
    atmosphere.shapeLook(lookUniforms, WORLD.elevationOffset, world ? world.water.underwater : 0)
    const cirrus = atmosphere.living.cirrus
    skyUniforms.uSkyCirrus.value.set(cirrus.wisps, cirrus.streaks)
    // Under the loading screen nothing is drawn until the last covered frames, which leaves
    // the frame to building the view.
    const drawn = !holdStart || state.ready || startStage === 'draw'
    const renderStart = performance.now()
    if (!drawn) camera.updateMatrixWorld()
    else {
      ultra?.update(plan, delta / 1000, scene, camera, atmosphere.light.sun, atmosphere.sunShadowStrength)
      if (finishing) {
        const toSun = atmosphere.light.sun
        shaftLight.sunY = toSun.y
        shaftLight.night = atmosphere.light.night
        shaftLight.sun = atmosphere.living.params.sun
        shaftLight.wet = atmosphere.living.params.wet
        const shafts = shaftStrength(plan.path, shaftLight)
        if (plan.path === 'ultra') ultra!.draw(plan, scene, camera, bufferSize.x, bufferSize.y, toSun, shafts)
        else {
          finish.setSize(bufferSize.x, bufferSize.y)
          renderer.setRenderTarget(finish.target)
          renderer.render(scene, camera)
          renderer.setRenderTarget(null)
          finish.draw(renderer, camera, toSun, shafts)
        }
        // The coach interior goes straight to the screen after the pass, since
        // resolving the multisampled target discards its samples. It takes the
        // grade and vignette in its own shader, so it matches the pass.
        lookUniforms.uLookGrade.value.x = 1
        cameras?.renderInterior(renderer)
        lookUniforms.uLookGrade.value.x = 0
      } else {
        renderer.render(scene, camera)
        cameras?.renderInterior(renderer)
      }
    }
    if (frameReaders.length > 0) for (const read of frameReaders.splice(0)) read(canvas)
    const renderEnd = performance.now()
    // After the render, which brought the camera's matrices up to date, so a board does not trail its summit by a frame.

    // Frames under the loading screen are slow on purpose and say nothing about the device.
    const report = state.ready || !holdStart ? governor.update(delta) : { ...governor.current, changed: false }
    if (report.changed && report.renderScale !== renderScale) {
      renderScale = report.renderScale
      resize()
    }

    statsAccumulator += delta
    if (statsAccumulator >= 200 || building) {
      statsAccumulator = 0
      world?.water.setLowDetail(levelSettings(report.quality, mobile).rippleLayers === 1)
      trains?.setInteriorRange(levelSettings(report.quality, mobile).interiorRange)
      world?.setDetailQuality(report.detail, mobile)
      atmosphere.setQuality(report.quality)
      world?.update(camera, flight?.flyer.position)
      tunnels?.update(camera.position)
      state.chunksInView = world ? world.chunksInView : 0
      if (cameras && state.intro === 'playing') state.introTime = Math.round(cameras.introTime() * 10) / 10
      if (settleHold > 0) settleHold--
      else if (world && !window.__sceneSettled && world.settled()) window.__sceneSettled = true
      groundPoint.set(camera.position.x, 0, camera.position.z)
      state.fps = Math.round(report.fps)
      state.frameTime = Math.round(report.frameTime * 10) / 10
      state.renderScale = report.renderScale
      state.quality = report.quality
      state.detailLevel = report.detail
      state.qualityAuto = report.auto
      state.drawCalls = renderer.info.render.calls
      state.triangles = renderer.info.render.triangles
      if (flight) {
        const flyer = flight.flyer
        // The camera, not the flyer: on a train the two differ by a few metres.
        state.altitude = Math.round(camera.position.y + WORLD.elevationOffset)
        state.altitudeAboveGround = Math.round(camera.position.y - sampleHeight(camera.position.x, camera.position.z))
        // A held review start is standing still whatever velocity it keeps.
        state.speed = cameras
          ? Math.round(cameras.speed() * 3.6)
          : flight.holding ? 0 : Math.round(flyer.velocity.length() * 3.6)
        cameras?.writeState()
        nearestStation(flyer.position.x, flyer.position.z)
        state.turningBack = flyer.turningBack
        state.brusioDistance = Math.round(Math.hypot(camera.position.x - BRUSIO.x, camera.position.z - BRUSIO.z))
        state.throttle = Math.round(flyer.throttle * 100) / 100
        // From the camera, not the flyer, so the pilot view matches what is
        // on screen from a train as well. North is -Z and a positive yaw
        // turns west, so the compass heading is the yaw negated.
        attitude.setFromQuaternion(camera.quaternion, 'YXZ')
        state.heading = Math.round((((-attitude.y * 180) / Math.PI) % 360 + 360) % 360)
        state.pitch = Math.round((attitude.x * 180) / Math.PI)
        state.bank = Math.round((attitude.z * 180) / Math.PI)
      } else {
        state.altitude = Math.round(camera.position.y)
        state.altitudeAboveGround = Math.round(camera.position.distanceTo(groundPoint))
        state.speed = 0
      }
    }

    // Before the first frame nothing counts the work left, so the bar moves with time.
    if (holdStart && !firstFrameDrawn) {
      const share = Math.floor(100 * START_LOAD_SHARE * (1 - Math.exp(-now / START_LOAD_MS))) / 100
      if (share > state.startProgress) state.startProgress = share
    }
    if (!firstFrameDrawn && contentReady) {
      performance.mark('first frame')
      firstFrameDrawn = true
      startWaitFrom = now
      if (holdStart) world?.afterFirstFrame()
    }
    if (!state.ready && firstFrameDrawn && startPrepared(now)) {
      state.ready = true
      state.startProgress = 1
      if (holdStart) {
        renderer.debug.checkShaderErrors = true
        world?.setHurry(false)
        if (flight) flight.holding = false
        // The first flight holds its train until the player starts it.
        if (trains && !introWanted) trains.holding = false
      }
      window.__readyResources = [
        location.href,
        ...performance.getEntriesByType('resource').map((entry) => entry.name),
      ]
      window.__sceneReady = true
      if (!holdStart) world?.afterFirstFrame()
    } else if (reshot) {
      reshot = false
      window.__sceneReady = true
    }
    if (probe) {
      const work = performance.now() - workStart - (renderEnd - renderStart)
      if (work > probe.longestWorkMs) probe.longestWorkMs = work
      if (renderEnd - renderStart > probe.longestRenderMs) probe.longestRenderMs = renderEnd - renderStart
    }
  }

  const BRUSIO = toWorld(WORLD_PRESETS.brusio!.lat, WORLD_PRESETS.brusio!.lon)

  const STATION_RANGE = 3000

  function nearestStation(x: number, z: number): void {
    const stations = world?.data.line.stations
    let best: string | null = null
    let bestD = Infinity
    let bearing = NaN
    if (stations) {
      for (const station of stations) {
        const dx = station.world[0]! - x
        const dz = station.world[2]! - z
        const d = Math.hypot(dx, dz)
        if (d < bestD) {
          bestD = d
          best = station.name
          // East is +X and north is -Z.
          bearing = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360
        }
      }
    }
    state.stationBearing = Math.round(bearing)
    state.nearestStation = bestD <= STATION_RANGE ? best : null
    state.nearestStationDistance = bestD <= STATION_RANGE ? Math.round(bestD) : Infinity
  }

  // Debug only, so it may allocate once when started.
  let probe: {
    moves: boolean
    start: number
    duration: number
    frames: number
    longestFrameMs: number
    longestWorkMs: number
    longestRenderMs: number
    resolve: (result: { frames: number; longestFrameMs: number; longestWorkMs: number; longestRenderMs: number }) => void
  } | null = null
  const flightFrom = new Vector3()
  const flightTo = new Vector3()
  const flightLook = new Vector3()

  function stepProbe(now: number, rawDelta: number): void {
    const f = probe!
    if (f.start < 0) f.start = now
    else {
      f.frames++
      if (rawDelta > f.longestFrameMs) f.longestFrameMs = rawDelta
    }
    const t = Math.min((now - f.start) / f.duration, 1)
    if (f.moves) {
      camera.position.lerpVectors(flightFrom, flightTo, t)
    camera.position.y = sampleHeight(camera.position.x, camera.position.z) + 300
    flightLook.lerpVectors(flightFrom, flightTo, Math.min(t + 0.05, 1))
    flightLook.y = camera.position.y - 150
    camera.lookAt(flightLook)
    }
    if (t >= 1) {
      probe = null
      f.resolve({
        frames: f.frames,
        longestFrameMs: f.longestFrameMs,
        longestWorkMs: f.longestWorkMs,
        longestRenderMs: f.longestRenderMs,
      })
    }
  }

  type ProbeResult = {
    frames: number
    longestFrameMs: number
    longestWorkMs: number
    longestRenderMs: number
    longestTaskMs?: number
  }

  function startProbe(seconds: number, moves: boolean): Promise<ProbeResult> {
    return new Promise((resolve) => {
      // Long tasks are the main thread's own measure of a blocked frame,
      // independent of how long the software GPU takes to draw.
      let longestTaskMs = 0
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) longestTaskMs = Math.max(longestTaskMs, entry.duration)
      })
      observer.observe({ type: 'longtask', buffered: false })
      probe = {
        moves,
        start: -1,
        duration: seconds * 1000,
        frames: 0,
        longestFrameMs: 0,
        longestWorkMs: 0,
        longestRenderMs: 0,
        resolve: (result) => {
          observer.disconnect()
          resolve({ ...result, longestTaskMs })
        },
      }
    })
  }

  if (options.pinned && inWorld) {
    window.__flyAcross = (seconds: number) => {
      const stations = world?.data.line.stations
      if (!stations || stations.length < 2) throw new Error('world not ready')
      const a = stations[0]!.world
      const b = stations[stations.length - 1]!.world
      flightFrom.set(a[0]!, 0, a[2]!)
      flightTo.set(b[0]!, 0, b[2]!)
      return startProbe(seconds, !flying)
    }
  }
  if (inWorld) window.__measureFrames = (seconds: number) => startProbe(seconds, false)
  if (inWorld) {
    window.__drawnGround = (x: number, z: number) => {
      if (!world) return null
      const lod = world.terrain.lodAt(x, z)
      // Under a drawn patch the shader sinks the chunk, so the patch is the ground.
      const patch = world.detail ? patchSurfaceAt(world.detail, world.data.field, x, z) : null
      if (patch !== null) return { y: patch, lod, patch: true }
      const ray = new Raycaster(new Vector3(x, 10000, z), new Vector3(0, -1, 0))
      const hits = ray.intersectObject(world.terrain.group, true)
      return hits.length > 0 ? { y: hits[0]!.point.y, lod, patch: false } : null
    }
    window.__ahead = (range) => ({ near: camera.near, hits: aheadOf(scene, camera, range) })
  }

  if (options.record && inWorld) {
    window.__record = {
      pose: (pose) => {
        recordPose = pose
      },
      skyRate: (rate) => {
        skyRate = rate
      },
      dayTime: (dayTime) => atmosphere.setTime(dayTime),
      cableTime: () => undefined,
    }
  }

  if (options.pinned && inWorld) {
    window.__setShot = (search: string) => {
      if (!world || !trains) throw new Error('world not ready')
      const next = readOptions(search)
      const built = world
      const line = built.data.line
      // The URL contract decides every value, so a batch shot and a reloaded
      // shot of the same URL resolve the same way.
      Object.assign(options, next)
      governor.pin(next.quality ?? 'high', next.scale ?? 1)
      state.quality = governor.current.quality
      state.detailLevel = governor.current.detail
      state.ultra = next.ultra && !mobile
      state.windFx = next.windFx
      setUltraParts(next.ultraParts ?? { shadows: true, ao: true, tone: true })
      if (governor.current.renderScale !== renderScale) {
        renderScale = governor.current.renderScale
        resize()
      }
      atmosphere.setTime(next.dayTime ?? dayTimeOf(next.time))
      atmosphere.setWeather(next.weather)
      atmosphere.setSeason(next.season ?? 'summer')
      trains.setSeason(next.season ?? 'summer')
      // A long step lands the weather blend and the two-minute snowline at
      // their targets at once, as a fresh page starts them, without reaching
      // into the weather module. Particles wrap, so they take any step.
      atmosphere.frame(1e4, pixelSize(), renderer.getPixelRatio(), 0)

      const reviewCam = next.worldViewSet && isWorldPreset(next.preset)
      let from: Vector3
      let to: Vector3
      if (reviewCam) {
        const view = presetCamera(next.preset, next.worldView, built.data.field, line)
        from = view.position
        to = view.target
      } else {
        const start = flightStart(next.pose ?? flightPreset(next.preset), sampleHeight)
        from = new Vector3(start.x, start.y, start.z)
        to = new Vector3(start.lookX, start.lookY, start.lookZ)
      }
      if (flight) {
        const dx = to.x - from.x
        const dz = to.z - from.z
        flight.holding = true
        flight.flyer.teleport(from.x, from.y, from.z, Math.atan2(-dx, -dz), Math.atan2(to.y - from.y, Math.hypot(dx, dz)))
        flight.update(0, camera, performance.now())
      }
      const placed = !reviewCam && !next.pose ? flightPreset(next.preset).train : undefined
      trains.setTime(next.trainTime ?? (placed ? Trains.timeOnArc(line, placed.arc, placed.direction) : Trains.timeInView(line, from, to, sampleHeight)))
      trains.holding = true
      if (next.trainView !== null && flight) {
        const view = trains.viewFrom(next.trainView, sampleHeight)
        const dx = view.target.x - view.position.x
        const dz = view.target.z - view.position.z
        const pitch = Math.atan2(view.target.y - view.position.y, Math.hypot(dx, dz))
        flight.flyer.teleport(view.position.x, view.position.y, view.position.z, Math.atan2(-dx, -dz), pitch)
        flight.update(0, camera, performance.now())
      }
      if (next.camera !== 'drive') window.__cameras?.set(next.camera)
      if (next.look) window.__cameras?.look(next.look)
      cameras?.update(0, performance.now())
      camera.updateMatrixWorld()
      built.update(camera, flight?.flyer.position)
      tunnels?.update(camera.position)
      tunnels?.snap()
      window.__sceneReady = false
      window.__sceneSettled = false
      reshot = true
      // The terrain levels and foliage cells are replanned on the 5 Hz timer,
      // so two ticks pass before `settled()` can see the new camera's work.
      settleHold = 2
    }
  }


  renderer.setAnimationLoop(frame)

  window.__intro = {
    phase: () => state.intro,
    time: () => (cameras ? cameras.introTime() : 0),
    start: () => startIntro(null, false),
    play: () => cameras?.playIntro(),
    skip: () => cameras?.endIntro(),
  }

  window.__sceneStats = () => ({
    preset: options.preset,
    unsettled: world ? world.unsettled().join(', ') : '',
    startWaits: world ? world.startWaits().join(', ') : '',
    time: state.time,
    dayTime: state.dayTime,
    weather: state.weather,
    season: state.season,
    camera: options.camera,
    model: reviewing ? options.model : '',
    view: reviewing ? options.view : '',
    loadError: loadError ?? '',
    shot: options.shot,
    windNow: Math.round(atmosphere.windNow * 100) / 100,
    quality: state.quality,
    renderPath: currentPlan().path,
    ultra: state.ultra ? formatUltraParts(currentPlan()) : '',
    shadowMap: renderer.shadowMap.enabled ? 1 : 0,
    ...(ultra ? ultra.stats() : {}),
    fps: state.fps,
    frameTime: state.frameTime,
    drawCalls: renderer.info.render.calls,
    triangles: renderer.info.render.triangles,
    geometries: renderer.info.memory.geometries,
    textures: renderer.info.memory.textures,
    programs: renderer.info.programs?.length ?? 0,
    renderScale: state.renderScale,
    msaaSamples: state.msaaSamples,
    detailLevel: state.detailLevel,
    width: cssWidth,
    height: cssHeight,
    worldView: inWorld ? options.worldView : '',
    ...(world ? world.stats() : {}),
    ...(trains ? trains.stats() : {}),
  })

  return {
    command(command: EngineCommand): void {
      if (command.name === 'time') {
        atmosphere.setTime(command.value)
      } else if (command.name === 'weather') {
        atmosphere.setWeather(command.weather)
      } else if (command.name === 'timeFlow') {
        atmosphere.setTimeFlowing(command.on)
      } else if (command.name === 'weatherChange') {
        atmosphere.setWeatherChanging(command.on)
      } else if (command.name === 'live') {
        atmosphere.setLive(command.on)
      } else if (command.name === 'quality') {
        if (command.level === 'auto') governor.unlockQuality()
        else governor.lockQuality(command.level === 'ultra' ? 'high' : command.level)
        state.ultra = command.level === 'ultra' && !mobile
        state.quality = governor.current.quality
        state.detailLevel = governor.current.detail
        state.qualityAuto = governor.current.auto
      } else if (command.name === 'ultraParts') {
        setUltraParts(command)
      } else if (command.name === 'readFrame') {
        frameReaders.push(command.read)
      } else if (command.name === 'pause') {
        paused = command.on
        state.paused = command.on
      } else if (command.name === 'mapLive') {
        mapLiveOn = command.on
        if (command.on) writeMapLive()
      } else if (command.name === 'flyTo') {
        flight?.jumpTo(command.x, command.z)
      } else if (command.name === 'throttle') {
        if (flight) {
          const value = Math.min(Math.max(command.value, FEEL.minThrottle), FEEL.maxThrottle)
          // A HUD lever is input like a key, so it ends a pinned shot's hold as keys do.
          flight.holding = false
          flight.flyer.throttle = value
          state.throttle = Math.round(value * 100) / 100
        }
      } else if (command.name === 'sound') {
        // The audio reads both at its next tick, so this works before audio starts.
        if (command.volume !== undefined) state.soundVolume = Math.min(Math.max(command.volume, 0), 1)
        if (command.muted !== undefined) state.soundMuted = command.muted
        if (command.musicVolume !== undefined) state.musicVolume = Math.min(Math.max(command.musicVolume, 0), 1)
        if (command.music !== undefined) state.musicOn = command.music
      } else if (command.name === 'intro') {
        if (command.on) startIntro(null, false)
        else cameras?.endIntro()
      } else if (command.name === 'introPlay') {
        cameras?.playIntro()
      } else if (command.name === 'windFx') {
        state.windFx = command.on
        writeWindFxOn(command.on)
      } else if (command.name === 'mouseCapture') {
        mouseCaptureOn = command.on
        flight?.setMouseCapture(command.on)
      } else if (command.name === 'season') {
        atmosphere.setSeason(command.season)
        trains?.setSeason(command.season)
      } else if (command.name === 'preset') {
        flight?.goToPreset(command.index)
      } else if (command.name === 'camera') {
        cameras?.select(command.camera)
      } else if (command.name === 'cycle' || command.name === 'follow' || command.name === 'ride' || command.name === 'sit' || command.name === 'stand') {
        cameras?.command(command.name)
      }
    },
    dispose(): void {
      disposed = true
      renderer.setAnimationLoop(null)
      removeEventListener('resize', resize)
      review?.dispose()
      cameras?.dispose()
      trains?.dispose()
      tunnels?.dispose()
      world?.dispose()
      atmosphere.dispose()
      disposeModelLoader()
      scene.traverse((object) => {
        const mesh = object as Mesh
        mesh.geometry?.dispose?.()
        const material = mesh.material
        if (Array.isArray(material)) material.forEach((m) => m.dispose())
        else material?.dispose?.()
      })
      disposeSharedMaterials()
      disposeLook()
      finish?.dispose()
      ultra?.dispose()
      renderer.dispose()
      delete window.__sceneReady
      delete window.__sceneStats
      delete window.__flyAcross
      delete window.__measureFrames
      delete window.__drawnGround
      delete window.__ahead
      delete window.__setShot
      delete window.__intro
      state.intro = 'off'
      flight?.dispose()
      delete window.__readyResources
      delete window.__sceneSettled
      state.ready = false
      state.turningBack = false
    },
  }
}
