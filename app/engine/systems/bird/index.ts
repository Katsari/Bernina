/**
 * The golden eagle in the world. Until the player flies it, the system
 * draws nothing and builds nothing: `show` makes the model on first use and
 * places one posed eagle, for the review sheets. Flying, it also draws the
 * outline of the landing spot on offer, the wingtip ribbons and the
 * dive's wind.
 */
import { Color, Euler, Quaternion, Vector3, type PerspectiveCamera, type Scene } from 'three/webgpu'
import { POSES, blendPoses, clonePose, forwardKinematics, solvePose, type BirdPose, type JointWorld, type PoseName } from '../../bird/pose'
import { jointIndex } from '../../bird/skeleton'
import type { LinePlan } from '../../cablecars/layout'
import type { PerchSpot } from '../../bird/perch'
import type { FlutterView } from '../../bird/flutter'
import type { TrainsView } from '../../train/pose'
import { newEagleSoundState, type EagleSoundState } from '../../bird/sound'
import { FinishGateMarker, PerchMarker, StartGlints, type GateBox } from './marker'
import { PerchWorld } from './perch-world'
import { WingTrails } from './trails'
import { WaterSpray } from './water-spray'
import { DiveWind } from './dive-wind'
import { Motes, type MoteAir } from './motes'
import { createBirdGhostMaterial, createBirdMaterial, type BirdGhostHandle, type BirdMaterialHandle } from '../../materials/nodes/bird'
import { createGhostGlintMaterial, type GhostGlintHandle } from '../../materials/nodes/ghost-glint'
import type { GhostPose } from '../../bird/ghost'
import { GhostEagle } from './ghost-eagle'
import { PlumageAtlas } from './plumage-atlas'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { FrameContext, System, SystemContext } from '../system'
import { EagleModel } from './eagle-model'
import { neckFullness } from '../../bird/fold-morph'
import { Wingtips } from '../../bird/wingtip'
import { EaglePlay } from './play'
import { WORLD } from '../../geo'
import { lakeSurfaceAt } from '../../underwater/view'
import { ObstacleField, addLineObstacles, canopyLayer } from '../../bird/colliders'
import { planTunnels } from '../../track/tunnel-plan'
import { portalFaces } from '../../track/portal-faces'
import type { EngineEvents } from '../events'
import type { OverlayScene } from '../../render/overlay'

export interface BirdPlacement {
  /** World metres of the bird's body middle. */
  position: { x: number; y: number; z: number }
  /** The bird's turn about world up, radians; 0 faces world +Z. */
  yaw: number
  /** Nose up (+) on top of the pose's own pitch, radians. */
  pitch: number
  /** Bank, right wing down (+), radians, after yaw and pitch. */
  roll?: number
  /** Turn about the camera's right axis after yaw and pitch, radians; + shows the underside. */
  below?: number
  /** The camera's right axis, for `below`. */
  belowAxis?: { x: number; y: number; z: number }
  pose: PoseName | BirdPose
  /** Level of detail held for review (0 near to 2 far); null picks by size on screen. */
  lod: number | null
  /** The fingers' and tail feathers' own movement in the air, or null. */
  flutter?: FlutterView | null
}

/** An eagle placed in front of the camera, for review. */
export interface BirdInView {
  pose: PoseName | BirdPose
  /** Metres in front of the eye. */
  distance: number
  /** Degrees the bird turns about world up; 0 shows it side on, beak to the right of the screen. */
  angle: number
  /** Metres above (+) the middle of the view. */
  lift: number
  /** Metres right (+) of the middle of the view. */
  across: number
  /** Extra nose up, degrees. */
  pitch: number
  lod: number | null
  /** Puts the camera on the bird's back looking forward over its head, instead of the bird in front of the camera. */
  mount: boolean
  /** Degrees the bird is turned to show its underside to the camera, as if seen from below. */
  below: number
  /** Bank to the right (+), degrees. */
  roll: number
  /** A joint to put in the middle of the view instead of the body's middle, for close-ups; null for none. */
  focus: string | null
  /** The fingers' and tail feathers' own movement, for a glide strip; null for none. */
  flutter: FlutterView | null
}

/** Where the camera sits on the bird in the back view: over the shoulders, behind and above the head, bird frame, metres. */
const BACK_MOUNT = new Vector3(0, 0.34, -0.42)
/** Nearest the near plane comes for a bird right at the eye, metres; a power of two, as the flyer's own near planes are. */
const BIRD_NEAR = 0.0625
/** Half the wingspan and a little more, metres: the nearest any part of the bird can be to its middle. */
const HALF_SPAN = 1.2
/** Share of the ghost's pixels drawn close by, and far off, from `GHOST_FAR` metres on: a far ghost is only a few pixels wide, so the dither must not thin it out. */
const GHOST_OPACITY = 0.6
const GHOST_FAR_OPACITY = 0.95
const GHOST_FAR = [15, 50] as const
/** Metres from the eye over which the distant ghost's soft glint fades in so it reads against mountain slopes. */
const GHOST_GLINT = [60, 140] as const

/** The moving things the eagle can land on, read from their systems by the binding. */
export interface BirdSources {
  trains(): TrainsView | null
  cables(): readonly LinePlan[]
}

/** Metres round the eagle the ground's solid boxes (walls, parapets, vehicles) are gathered each frame: more than a fast stoop covers in a frame. */
const SOLID_REACH = 60
/** Milliseconds a tick may spend finding landing spots. */
const PERCH_BUDGET_MS = 3
/** The wingtip ribbons follow the lift, as tip vortices do: they show from these loads, g, gliding at 1 g reads at `RIBBON_GLIDE` of a hard turn's strength, and need at least these airspeeds, m/s. They fade over these wingbeat amplitudes and shares of the landing flare. */
const RIBBON_LOAD = [0.4, 2.2] as const
const RIBBON_GLIDE = 0.55
const RIBBON_SPEED = [5, 8] as const
const RIBBON_FLAP = [0.06, 0.3] as const
const RIBBON_FLARE = [0.2, 0.7] as const
/** Folding into a stoop hands over from the ribbons to the dive's wind over this dive share. */
const RIBBON_DIVE = [0.15, 0.45] as const
/** The dive's wind: dive share and airspeed ranges over which it grows. */
const DIVE_SHARE = [0.25, 0.9] as const
const DIVE_SPEED = [18, 50] as const
/** Out of a stoop the same currents stream past the edges at `EDGE_SHARE` of a stoop's strength, growing over these airspeeds, m/s. */
const EDGE_SPEED = [22, 30] as const
const EDGE_SHARE = 0.3
/** Close over the ground they stream past at up to `LOW_SHARE` more, from `LOW_NEAR` metres up (most at the first), growing over `LOW_SPEED` m/s. */
const LOW_NEAR = [3, 15] as const
const LOW_SPEED = [16, 30] as const
const LOW_SHARE = 0.35
/** The vignette darkens the corners up to `VIGNETTE_MOST` over these airspeeds, m/s. */
const VIGNETTE_SPEED = [30, 45] as const
const VIGNETTE_MOST = 0.08
/** Seeds and insects thin out over these heights above the ground, metres, to this share; snow and drizzle fill the air at any height. */
const MOTES_HIGH = [40, 200] as const
const MOTES_ALOFT = 0.35
/** Wind strength 1 (a storm) as m/s, as the flight reads it. */
const STORM_WIND = 15

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

export interface BirdReadout {
  shown: boolean
  /** Index of the level drawn, 0 near to 2 far. */
  lod: number
  triangles: number
  /** True once the painted plumage is in its texture. */
  plumage: boolean
  /** The view camera's vertical field of view, degrees, so a review can map metres at a distance to pixels. */
  fovDeg: number
}

export class BirdSystem implements System {
  readonly name = 'bird'
  private scene: Scene | null = null
  private camera: PerspectiveCamera | null = null
  private uniforms: FrameUniforms | null = null
  private material: BirdMaterialHandle | null = null
  private atlas: PlumageAtlas | null = null
  private model: EagleModel | null = null
  private placement: BirdPlacement | null = null
  /** Drawing buffer height, pixels. */
  private bufferHeight = 1080
  private readonly flown: BirdPlacement = { position: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, roll: 0, pose: 'glide', lod: null }
  private readonly local = new Float32Array(solvePose(POSES.glide).length)
  private readonly turn = new Quaternion()
  private readonly euler = new Euler(0, 0, 0, 'YXZ')
  private readonly eye = new Vector3()
  private readonly tilt = new Quaternion()
  private readonly axis = new Vector3()
  /** The eagle the player flies; made at init, flown while the flight's pilot. */
  play: EaglePlay | null = null
  /** True while the player flies the eagle. */
  private flying = false
  /** False keeps the flown eagle undrawn while it flies, to measure its cost against the same view. */
  drawFlown = true
  /** Level of detail held for the flown eagle, null to pick by size on screen. */
  flownLod: number | null = null
  private perches: PerchWorld | null = null
  private marker: PerchMarker | null = null
  private glints: StartGlints | null = null
  private finishGate: FinishGateMarker | null = null
  private trails: WingTrails | null = null
  private spray: WaterSpray | null = null
  private waterAt: ((x: number, z: number) => number) | null = null
  private diveWind: DiveWind | null = null
  private motes: Motes | null = null
  private readonly moteAir: MoteAir = { strength: 0, seeds: 1, snow: 0, rain: 0, windX: 0, windZ: 0, rising: 0, vx: 0, vy: 0, vz: 0, pixel: 0.001, light: { r: 1, g: 1, b: 1 } }
  private vignette = 0
  /** Seconds of tailwind left last frame, to see one start. */
  private tailwindLeft = 0
  private readonly tailwindAt = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }
  private readonly markAt = { x: 0, y: 0, z: 0 }
  private readonly tips = new Float32Array(6)
  private tipFinder: Wingtips | null = null
  private joints: JointWorld | null = null
  private readonly tip = new Vector3()
  private readonly sound = newEagleSoundState()
  /** True when the flown eagle was drawn this frame. */
  private flownNow = false
  private readonly light = new Color()
  private events: EngineEvents | null = null
  private overlay: OverlayScene | null = null
  private ghost: GhostEagle | null = null
  private ghostMaterial: BirdGhostHandle | null = null
  private ghostGlint: GhostGlintHandle | null = null
  /** Where the race's ghost flies this frame, or null for none; the race sets it before this system updates. */
  private ghostPose: GhostPose | null = null
  private readonly ghostLocal = new Float32Array(this.local.length)
  private readonly ghostBody = clonePose(POSES.glide)

  constructor(private readonly sources: BirdSources = { trains: () => null, cables: () => [] }) {}

  async init(context: SystemContext): Promise<void> {
    this.scene = context.scene
    this.camera = context.camera
    this.uniforms = context.uniforms
    this.events = context.events
    this.bufferHeight = context.canvas.height || this.bufferHeight
    const water = lakeSurfaceAt(context.data.atlas)
    this.waterAt = water
    const uniforms = context.uniforms
    const wind = { x: 1, z: 0, strength: 0 }
    const data = context.data
    // The forest mask is replaced once it streams in, so it is read through `data` each time.
    const canopy = canopyLayer((x, z) => data.forest.coverage(x, z), context.heightAt)
    this.play = new EaglePlay({
      heightAt: context.heightAt,
      floorAt: (x, z) => Math.max(context.floorAt(x, z), water(x, z) + 0.5),
      solidAt: (x, z, y) => context.floorAt(x, z, y),
      waterAt: water,
      canopyAt: canopy,
      obstacles: () => this.makeObstacles(context),
      surfaceAt: (x, z) => Math.max(context.surfaceAt(x, z), water(x, z) + 0.5),
      sun: () => uniforms.solarDirection.value,
      wind: () => {
        wind.x = uniforms.windDirection.value.x
        wind.z = uniforms.windDirection.value.y
        wind.strength = uniforms.windStrength.value
        return wind
      },
      elevationOffset: WORLD.elevationOffset,
      half: context.data.field.half,
    })
    this.perches = new PerchWorld({
      heightAt: context.heightAt,
      surfaceAt: context.surfaceAt,
      lakeAt: water,
      data: context.data,
      trains: this.sources.trains,
      cables: this.sources.cables,
    })
    this.play.perches = this.perches
    this.marker = new PerchMarker(context.scene, context.uniforms)
    this.glints = new StartGlints(context.scene, context.uniforms)
    this.finishGate = new FinishGateMarker(context.scene, context.uniforms)
    this.trails = new WingTrails(context.scene)
    this.spray = new WaterSpray(context.scene)
    this.diveWind = new DiveWind(context.scene)
    if (context.overlay) {
      this.overlay = context.overlay
      this.motes = new Motes(context.overlay)
    }
    // Painted beside the game from the start, so the feathers are there when the eagle first shows.
    this.atlas = new PlumageAtlas()
  }

  /** Gallery pillars and masts along the line as the track draws them, and the coaches and the ground's solid boxes near the eagle each frame. */
  private makeObstacles(context: SystemContext): { query: ObstacleField; near(x: number, z: number): void } {
    const field = new ObstacleField()
    const line = context.data.line
    addLineObstacles(field, line, planTunnels(line, portalFaces(line, context.data.field), context.heightAt))
    return {
      query: field,
      near: (x, z) => {
        const trains = this.sources.trains()
        if (trains) field.setCoaches(trains, x, z)
        field.clearBoxes()
        context.ground.solidsNear(x, z, SOLID_REACH, field)
      },
    }
  }

  /** Starts or stops drawing the flown eagle; the binding hands the flight to `play`. The cameras give way to it. */
  setFlying(on: boolean): void {
    this.events?.emit('eagleFlying', { on })
    this.flying = on
    if (on) {
      this.trails?.build()
      this.spray?.build()
      this.marker?.build()
      this.glints?.build()
      this.finishGate?.build()
      this.diveWind?.build()
      this.motes?.build()
      this.buildGhost()
    }
    else {
      this.hide()
      this.marker?.hide()
      this.glints?.show([])
      this.finishGate?.show(null)
    }
  }

  /** Glints over `perches` (world metres of the feet) while the eagle flies, or none with an empty list. */
  setStartGlints(perches: readonly { x: number; y: number; z: number }[]): void {
    this.glints?.show(this.flying ? perches : [])
  }

  /** Marks the race's finish gate while the eagle flies, or fades it out with null. */
  setFinishGate(gate: GateBox | null): void {
    this.finishGate?.show(this.flying ? gate : null)
  }

  /** The race's ghost, made with the flown eagle so nothing is built mid-race. */
  private buildGhost(): void {
    if (this.ghost || !this.uniforms || !this.atlas) return
    this.atlas.ensure()
    this.ghostMaterial = createBirdGhostMaterial(this.uniforms, this.atlas.texture)
    this.ghostGlint = createGhostGlintMaterial(this.uniforms)
    this.ghost = new GhostEagle(this.ghostMaterial.material, this.ghostGlint.material)
  }

  /** Flies the ghost at `pose` this frame, or hides it with null. `pose` is read during this frame's update. */
  setGhost(pose: GhostPose | null): void {
    this.ghostPose = pose
  }

  get flyingEagle(): boolean {
    return this.flying
  }

  /** The camera the eagle is switched in front of. */
  get viewCamera(): PerspectiveCamera | null {
    return this.camera
  }

  /** Shows one eagle as `placement` says, building the model the first time. */
  show(placement: BirdPlacement): void {
    if (!this.scene || !this.uniforms) return
    if (!this.model) {
      this.atlas!.ensure()
      this.material = createBirdMaterial(this.uniforms, this.atlas!.texture)
      this.model = new EagleModel(this.material.material)
    }
    this.placement = placement
    const pose = typeof placement.pose === 'string' ? POSES[placement.pose] : placement.pose
    this.model.setPose(solvePose(pose, this.local, undefined, placement.flutter ?? null), pose.wingL.fold, pose.wingR.fold, neckFullness(pose))
    const root = this.model.root
    root.position.set(placement.position.x, placement.position.y, placement.position.z)
    this.euler.set(-placement.pitch, placement.yaw, placement.roll ?? 0)
    root.quaternion.copy(this.turn.setFromEuler(this.euler))
    if (placement.below && placement.belowAxis) {
      this.tilt.setFromAxisAngle(this.axis.set(placement.belowAxis.x, placement.belowAxis.y, placement.belowAxis.z), -placement.below)
      root.quaternion.premultiply(this.tilt)
    }
    if (!root.parent) this.scene.add(root)
  }

  /** Shows one eagle in front of the camera as it stands now. */
  showInView(view: BirdInView): void {
    const camera = this.camera
    if (!camera) return
    const forward = camera.getWorldDirection(new Vector3())
    const right = new Vector3().crossVectors(forward, camera.up).normalize()
    const up = new Vector3().crossVectors(right, forward).normalize()
    const named = typeof view.pose === 'string' ? POSES[view.pose] : view.pose
    const pose = clonePose(named)
    pose.roll += view.roll
    if (view.mount) {
      const yaw = Math.atan2(forward.x, forward.z)
      const pitch = Math.asin(Math.max(-1, Math.min(1, forward.y))) + (view.pitch * Math.PI) / 180
      const mount = BACK_MOUNT.clone().applyQuaternion(new Quaternion().setFromEuler(new Euler(-pitch, yaw, 0, 'YXZ')))
      const at = camera.position.clone().sub(mount)
      this.show({ position: { x: at.x, y: at.y, z: at.z }, yaw, pitch, pose, lod: view.lod, flutter: view.flutter })
      return
    }
    const at = camera.position.clone().addScaledVector(forward, view.distance).addScaledVector(up, view.lift).addScaledVector(right, view.across)
    if (view.focus) {
      // Shift the bird so the joint, not its middle, sits where the view aims.
      const world = forwardKinematics(solvePose(pose))
      const j = jointIndex(view.focus)
      const offset = new Vector3(world.positions[j * 3]!, world.positions[j * 3 + 1]!, world.positions[j * 3 + 2]!)
      offset.applyQuaternion(new Quaternion().setFromEuler(new Euler(-(view.pitch * Math.PI) / 180, Math.atan2(right.x, right.z) + (view.angle * Math.PI) / 180, 0, 'YXZ')))
      at.sub(offset)
    }
    this.show({
      position: { x: at.x, y: at.y, z: at.z },
      yaw: Math.atan2(right.x, right.z) + (view.angle * Math.PI) / 180,
      pitch: (view.pitch * Math.PI) / 180,
      below: (view.below * Math.PI) / 180,
      belowAxis: { x: right.x, y: right.y, z: right.z },
      pose,
      lod: view.lod,
      flutter: view.flutter,
    })
  }

  /** Whether the eagle casts a shadow. */
  setShadow(on: boolean): void {
    this.model?.setShadow(on)
  }

  hide(): void {
    this.placement = null
    this.model?.root.removeFromParent()
  }

  update(frame: FrameContext): void {
    const play = this.play
    const mode = play?.frame.mode
    this.air(this.flying && (play?.flown ?? false) && (mode === 'flight' || mode === 'approach' || mode === 'takeoff'), frame)
    if (this.flying && play) {
      this.flownNow = play.flown
      const flown = play.flown
      // A parked flight (another camera, the intro) does not fly the eagle, so it is not drawn.
      if (play.flown && this.drawFlown) {
        const f = play.frame
        this.flown.position.x = f.x
        this.flown.position.y = f.y
        this.flown.position.z = f.z
        this.flown.yaw = f.yaw
        this.flown.pitch = f.pitch
        this.flown.roll = f.roll
        this.flown.pose = f.pose
        this.flown.lod = this.flownLod
        this.flown.flutter = f.flutter
        this.show(this.flown)
      } else if (this.placement) this.hide()
      play.flown = false
      // After the eagle is posed for this frame, so the wingtip ribbons start at the tips as drawn, not a frame behind them.
      this.effects(flown, frame)
      this.tailwindStart(play.state)
    }
    this.flyGhost(frame)
    this.glints?.update(frame.dt, frame.camera)
    this.finishGate?.update(frame.dt, frame.camera)
    if (!this.placement || !this.model) return
    const distance = this.eye.copy(frame.camera.position).distanceTo(this.model.root.position)
    // A bird closer than the near plane would be cut open, so the plane comes in, but only as far as the nearest wingtip needs: a closer plane costs the far ground its depth precision. The cameras set it again each frame, before this system.
    const needed = Math.max(BIRD_NEAR, 2 ** Math.floor(Math.log2(Math.max((distance - HALF_SPAN) * 0.7, 1e-3))))
    if (frame.camera.near > needed) {
      frame.camera.near = needed
      frame.camera.updateProjectionMatrix()
    }
    this.model.updateLevel(distance, this.bufferHeight / ((frame.camera.fov * Math.PI) / 180), this.placement.lod)
  }

  /** True once the ground cover the landing checks read is known. */
  get perchesReady(): boolean {
    return this.perches?.ready ?? false
  }

  /** The flown eagle as the audio hears it; reused, so read it at once. */
  soundState(): EagleSoundState {
    const out = this.sound
    const play = this.play
    out.on = this.flying && this.flownNow && play !== null
    if (!play) return out
    const s = play.state
    out.x = s.x
    out.y = s.y
    out.z = s.z
    out.airspeed = play.mode === 'flight' || play.mode === 'approach' ? s.airspeed : Math.hypot(s.vx, s.vz)
    out.dive = s.dive
    out.flap = s.flap
    out.flapPhase = s.flapPhase
    out.beatRate = play.mode === 'takeoff' ? 2.8 : s.beatRate
    out.flare = play.flare
    out.touchdowns = play.touchdowns
    out.pushes = play.pushes
    out.calls = play.voice.count
    out.callSeed = play.voice.seed
    out.callTime = Math.max(0, play.voice.time)
    out.nearest = s.nearest
    out.passes = s.passes
    out.passSpeed = s.passSpeed
    out.cabPasses = s.cabPasses
    out.cabTrain = s.cabTrain
    out.rising = play.mode === 'flight' ? s.rising : 0
    const kind = play.spot?.kind
    out.surface = kind === 'train' || kind === 'pylon' ? 'metal' : kind === 'tree' ? 'wood' : kind === 'crag' || kind === 'ridge' ? 'rock' : 'ground'
    return out
  }

  /** Every landing spot within `reach` metres of the flown eagle now (pylons and trains anywhere with a large reach), for review. */
  spotsNear(reach?: number): PerchSpot[] {
    const out: PerchSpot[] = []
    if (this.perches && this.play) this.perches.spotsNear(this.play.state.x, this.play.state.z, out, reach)
    return out
  }

  tick(): void {
    const perches = this.perches
    if (!this.flying || !perches) return
    const until = performance.now() + PERCH_BUDGET_MS
    while (perches.tick() && performance.now() < until);
  }

  /** The outline of the landing spot, the wingtip ribbons and the dive's wind, from the flown eagle; all off when it is parked. */
  private effects(flown: boolean, frame: FrameContext): void {
    const play = this.play!
    const marker = this.marker
    const uniforms = this.uniforms
    if (marker) {
      const state = flown ? play.spotNow(this.markAt) : 0
      if (state > 0) marker.show(this.markAt.x, this.markAt.y, this.markAt.z, frame.camera.position, state === 2)
      else marker.hide()
      marker.update(frame.dt)
    }
    const f = play.frame
    const dive = flown && f.mode === 'flight' ? f.dive : 0
    const flying = flown && (f.mode === 'flight' || f.mode === 'approach')
    const lift = smoothstep(RIBBON_LOAD[0], 1, f.load) * (RIBBON_GLIDE + (1 - RIBBON_GLIDE) * smoothstep(1, RIBBON_LOAD[1], f.load))
    const trail = flying ? lift * smoothstep(RIBBON_SPEED[0], RIBBON_SPEED[1], f.airspeed) * (1 - smoothstep(RIBBON_FLAP[0], RIBBON_FLAP[1], f.flap)) * (1 - smoothstep(RIBBON_FLARE[0], RIBBON_FLARE[1], f.flare)) * (1 - smoothstep(RIBBON_DIVE[0], RIBBON_DIVE[1], dive)) : 0
    if (this.trails && uniforms) {
      if (trail > 0.02) this.wingtips()
      this.light.copy(uniforms.skyLight.value).multiplyScalar(0.9)
      this.trails.update(frame.dt, trail, this.tips, frame.camera.position, (2 * Math.tan((frame.camera.fov * Math.PI) / 360)) / this.bufferHeight, this.light)
    }
    if (this.spray && uniforms && this.waterAt) {
      const s = play.state
      const skim = flying ? s.waterSkim : 0
      const waterY = skim > 0.02 ? this.waterAt(s.x, s.z) : -Infinity
      this.spray.update(frame.dt, skim, s.x, waterY, s.z, s.heading, frame.camera.position, this.light)
    }
    if (this.diveWind && uniforms) {
      const stoop = smoothstep(DIVE_SHARE[0], DIVE_SHARE[1], dive) * smoothstep(DIVE_SPEED[0], DIVE_SPEED[1], f.airspeed)
      const s = play.state
      const low = LOW_SHARE * (1 - smoothstep(LOW_NEAR[0], LOW_NEAR[1], s.y - play.floorBelow())) * smoothstep(LOW_SPEED[0], LOW_SPEED[1], f.airspeed)
      const edge = flying ? EDGE_SHARE * smoothstep(EDGE_SPEED[0], EDGE_SPEED[1], f.airspeed) + low : 0
      const wind = flown ? Math.max(stoop, edge) : 0
      this.diveWind.update(frame.dt, wind, s, { x: s.vx, y: s.vy, z: s.vz }, frame.camera.aspect, (2 * Math.tan((frame.camera.fov * Math.PI) / 360)) / this.bufferHeight, this.light)
    }
  }

  /** The motes round the eye and the speed vignette, in the overlay; the overlay's camera follows the game's even when they are off. */
  private air(flying: boolean, frame: FrameContext): void {
    const motes = this.motes
    const uniforms = this.uniforms
    if (!motes || !uniforms) return
    const play = this.play!
    const s = play.state
    const a = this.moteAir
    const season = uniforms.season.value
    a.snow = smoothstep(0.5, 0.9, season.y)
    a.rain = (1 - a.snow) * smoothstep(0.2, 0.6, uniforms.wetness.value)
    a.seeds = 1 - a.snow - a.rain
    const above = s.y - play.floorBelow()
    const liftBoost = a.seeds * 0.35 * smoothstep(0.5, 2.2, s.rising)
    a.strength = flying ? Math.min(1, a.seeds * (MOTES_ALOFT + (1 - MOTES_ALOFT) * (1 - smoothstep(MOTES_HIGH[0], MOTES_HIGH[1], above))) + liftBoost + a.snow + a.rain) : 0
    const wind = uniforms.windStrength.value * STORM_WIND
    a.windX = uniforms.windDirection.value.x * wind
    a.windZ = uniforms.windDirection.value.y * wind
    a.rising = Math.max(0, s.rising)
    a.vx = s.vx
    a.vy = s.vy
    a.vz = s.vz
    // Per pixel as drawn: the overlay is drawn at the scene's scale.
    a.pixel = (2 * Math.tan((frame.camera.fov * Math.PI) / 360)) / (this.bufferHeight * frame.settings.sceneScale)
    a.light = this.light
    motes.update(frame.dt, frame.camera, a)
    const target = flying ? VIGNETTE_MOST * smoothstep(VIGNETTE_SPEED[0], VIGNETTE_SPEED[1], s.airspeed) : 0
    this.vignette += (target - this.vignette) * (1 - Math.exp(-frame.dt / 0.4))
    if (this.overlay) this.overlay.vignette.value = this.vignette
  }

  /** Tells the other systems when a tailwind starts, so the gust can show in the air. */
  private tailwindStart(s: EaglePlay['state']): void {
    if (s.tailwind > this.tailwindLeft + 0.5) {
      const at = this.tailwindAt
      at.x = s.x
      at.y = s.y
      at.z = s.z
      at.vx = s.vx
      at.vy = s.vy
      at.vz = s.vz
      this.events?.emit('eagleTailwind', at)
    }
    this.tailwindLeft = s.tailwind
  }

  /** Poses and places the ghost, fading it out within 4 m of the eye so it never fills the view. */
  private flyGhost(frame: FrameContext): void {
    const ghost = this.ghost
    const at = this.ghostPose
    if (!ghost || !this.scene) return
    if (!at || !this.flying) {
      ghost.root.removeFromParent()
      return
    }
    const body = this.ghostBody
    blendPoses(POSES.glide, POSES.dive, Math.min(1, Math.max(0, at.fold)), body)
    ghost.setPose(solvePose(body, this.ghostLocal), body.wingL.fold, body.wingR.fold, neckFullness(body))
    const root = ghost.root
    root.position.set(at.x, at.y, at.z)
    this.euler.set(-at.pitch, at.heading, at.bank)
    root.quaternion.setFromEuler(this.euler)
    const near = this.eye.copy(frame.camera.position).distanceTo(root.position)
    const share = GHOST_OPACITY + (GHOST_FAR_OPACITY - GHOST_OPACITY) * smoothstep(GHOST_FAR[0], GHOST_FAR[1], near)
    this.ghostMaterial!.opacity.value = share * Math.min(1, Math.max(0, (near - 1) / 3))
    const glintOpacity = smoothstep(GHOST_GLINT[0], GHOST_GLINT[1], near)
    if (this.ghostGlint) this.ghostGlint.opacity.value = glintOpacity
    ghost.updateGlint(frame.camera, near, glintOpacity > 0.01)
    if (!root.parent) this.scene.add(root)
  }

  /** The wingtips as drawn, in world metres, left then right, from the pose drawn this frame. */
  private wingtips(): void {
    const model = this.model
    const pose = this.placement?.pose
    if (!model || !pose) return
    this.joints = forwardKinematics(this.local, this.joints ?? undefined)
    this.tipFinder ??= new Wingtips(model.nearData)
    const p = typeof pose === 'string' ? POSES[pose] : pose
    this.tipFinder.find(this.joints, [p.wingL.fold, p.wingR.fold], this.tips)
    for (let k = 0; k < 2; k++) {
      this.tip.set(this.tips[k * 3]!, this.tips[k * 3 + 1]!, this.tips[k * 3 + 2]!).applyQuaternion(model.root.quaternion).add(model.root.position)
      this.tips[k * 3] = this.tip.x
      this.tips[k * 3 + 1] = this.tip.y
      this.tips[k * 3 + 2] = this.tip.z
    }
  }

  resize(_width: number, height: number): void {
    this.bufferHeight = height
  }

  readout(): BirdReadout {
    const model = this.model
    return { shown: this.placement !== null, lod: model?.level ?? -1, triangles: model ? model.triangles[model.level]! : 0, plumage: this.atlas?.ready ?? false, fovDeg: this.camera?.fov ?? 0 }
  }

  dispose(): void {
    this.hide()
    this.marker?.dispose()
    this.glints?.dispose()
    this.finishGate?.dispose()
    this.trails?.dispose()
    this.spray?.dispose()
    this.diveWind?.dispose()
    this.motes?.dispose()
    this.model?.dispose()
    this.material?.dispose()
    this.ghost?.dispose()
    this.ghostMaterial?.dispose()
    this.ghostGlint?.dispose()
    this.atlas?.dispose()
    this.model = null
    this.material = null
  }
}
