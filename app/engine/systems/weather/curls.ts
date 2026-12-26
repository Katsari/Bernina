/**
 * Wind curls near the eye: the CPU places a curl when it starts, from a
 * fixed seed, and the vertex shader moves, draws and lifts it over its 1 to
 * 2 s life. They start in the view, ahead of the eye, in loose groups that
 * travel together, more in gusts and on windward ground, and ride the wind
 * and the rise of the ground under it. A burst streams past the eagle when
 * its tailwind starts.
 */
import { BufferAttribute, Color, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, Vector3, type MeshBasicNodeMaterial, type PerspectiveCamera } from 'three/webgpu'
import { createWindCurlMaterial, createWindCurlUniforms, CURL_LOOK, CURL_MOTION, CURL_ORIGIN, CURL_SHAPE, CURL_TIME_WRAP, type WindCurlUniforms } from '../../materials/nodes/wind-curls'
import type { MaterialHandle } from '../../materials/nodes/handle'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { OverlayScene } from '../../render/overlay'
import { gustAt, type GustDrift, type WindNoise } from '../../weather/wind'
import { CURL, curlRate, curlShape, refPixel, windwardRise, type CurlShape } from '../../weather/curls'

const SEGMENTS = 40
/** Metres either side the ground's slope is judged over. */
const SLOPE_STEP = 4
/** Within this height over the ground a curl takes the ground's light or shade. */
const SHADE_REACH = 15
/** Curls a tailwind starts, the seconds over which they start, and how much faster than the eagle they stream past it. */
const TAILWIND_CURLS = [6, 10] as const
const TAILWIND_SECONDS = 0.9
const TAILWIND_OVERTAKE = 1.35
/** Metres from the eye a tailwind curl starts at least, clear of the near fade. */
const TAILWIND_CLEAR = 7

const WHITE = new Color(1, 1, 1)
const scratch = new Color()

/** `c` scaled so its brightest channel is 1: its hue and saturation without its strength. */
function hueOf(c: Color, out: Color): Color {
  const most = Math.max(c.r, c.g, c.b, 1e-6)
  return out.setRGB(c.r / most, c.g / most, c.b / most)
}

/**
 * The curls' display colours from this frame's light: a warm white in sun,
 * taking a little of the sun's hue, a cooler, darker white in shade, and
 * the haze's hue far off. With the sun down or a grey sky the sunlit
 * colour turns to the shaded one, and at night all three dim.
 */
export function curlTints(frame: FrameUniforms, grey: number, u: WindCurlUniforms): void {
  const night = frame.night.value
  const bright = 1 - 0.65 * night
  const shade = u.shadeTint.value.copy(WHITE).lerp(hueOf(frame.paintShadowTint.value, scratch), 0.5).multiplyScalar(0.8 * bright)
  const sunUp = Math.min(Math.max((frame.solarDirection.value.y + 0.02) / 0.1, 0), 1) * (1 - 0.7 * Math.min(Math.max(grey, 0), 1))
  u.sunTint.value.copy(WHITE).lerp(hueOf(frame.sunColor.value, scratch), 0.3).multiplyScalar(bright).lerp(shade, 1 - sunUp)
  u.hazeTint.value.copy(WHITE).lerp(hueOf(frame.hazeColor.value, scratch), 0.6).multiplyScalar(0.88 * bright)
  u.opacity.value = CURL.opacity * (1 - 0.6 * night)
}

/** xorshift32, so placing a curl allocates nothing. */
function nextRandom(seed: number): number {
  seed ^= seed << 13
  seed ^= seed >>> 17
  seed ^= seed << 5
  return seed >>> 0
}

/** What the curls see of the world and the weather this frame. */
export interface CurlAir {
  /** Wind, 0 calm to 1 storm, and the unit direction it blows toward. */
  strength: number
  dirX: number
  dirZ: number
  drift: GustDrift
  /** 0 sheltered to 1 on a ridge (`windExposure`). */
  exposure: number
  /** 0 clear to 1 overcast. */
  grey: number
  /** False when the weather, the menu or the water rules curls out: live curls finish, none start. */
  on: boolean
  /** Unit direction toward the sun, world. */
  sun: { x: number; y: number; z: number }
}

/** A tailwind's start: the eagle's place and velocity, world metres and m/s. */
export interface CurlGust {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
}

export class WindCurls {
  private readonly geometry = new InstancedBufferGeometry()
  private readonly origin: InstancedBufferAttribute
  private readonly motion: InstancedBufferAttribute
  private readonly shape: InstancedBufferAttribute
  private readonly look: InstancedBufferAttribute
  readonly uniforms: WindCurlUniforms = createWindCurlUniforms()
  private readonly handle: MaterialHandle<MeshBasicNodeMaterial>
  readonly mesh: Mesh
  /** Clock second each slot's curl ends. */
  private readonly ends: Float32Array
  private clock = 0
  private owed = 0
  private seed = 0x2f6b4d1d
  private readonly forward = new Vector3()
  private readonly right = new Vector3()
  private readonly up = new Vector3()
  private readonly gust: CurlGust = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }
  private gusted = false
  private readonly shapeNow: CurlShape = { lead: 0, turn: 0, tighten: 0, sense: 1 }
  live = 0

  /** @param overlay Where the curls are drawn, after the paint. */
  constructor(
    overlay: Pick<OverlayScene, 'curls' | 'sceneDepth'>,
    private readonly noise: WindNoise,
    private readonly heightAt: (x: number, z: number) => number,
    private readonly floorAt: (x: number, z: number) => number,
  ) {
    const positions = new Float32Array((SEGMENTS + 1) * 2 * 3)
    const index: number[] = []
    for (let i = 0; i <= SEGMENTS; i++) {
      for (let side = 0; side < 2; side++) {
        const k = (i * 2 + side) * 3
        positions[k] = i / SEGMENTS
        positions[k + 1] = side === 0 ? -1 : 1
      }
      if (i < SEGMENTS) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2)
    }
    this.geometry.setAttribute('position', new BufferAttribute(positions, 3))
    this.geometry.setIndex(index)
    const slots = (): InstancedBufferAttribute => new InstancedBufferAttribute(new Float32Array(CURL.max * 4), 4)
    this.origin = slots()
    this.motion = slots()
    this.shape = slots()
    this.look = slots()
    this.geometry.setAttribute(CURL_ORIGIN, this.origin)
    this.geometry.setAttribute(CURL_MOTION, this.motion)
    this.geometry.setAttribute(CURL_SHAPE, this.shape)
    this.geometry.setAttribute(CURL_LOOK, this.look)
    this.geometry.instanceCount = CURL.max
    this.ends = new Float32Array(CURL.max)
    // Empty slots get a valid shape, so no vertex is ever NaN, and a negative life, so none is alive.
    for (let i = 0; i < CURL.max; i++) this.empty(i)
    this.handle = createWindCurlMaterial(this.uniforms, overlay.sceneDepth)
    this.mesh = new Mesh(this.geometry, this.handle.material)
    this.mesh.name = 'wind-curls'
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    overlay.curls.add(this.mesh)
  }

  private random(): number {
    this.seed = nextRandom(this.seed)
    return this.seed / 4294967296
  }

  /** Starts a burst of curls round the eagle on the next update, if curls are on then. */
  tailwind(gust: CurlGust): void {
    Object.assign(this.gust, gust)
    this.gusted = true
  }

  /** Every frame. Allocates nothing. */
  update(dt: number, camera: PerspectiveCamera, air: CurlAir): void {
    this.clock = (this.clock + dt) % CURL_TIME_WRAP
    const u = this.uniforms
    u.time.value = this.clock
    u.pixel.value = refPixel(camera.fov)
    u.aspect.value = camera.aspect
    if (air.on && dt > 0) {
      // After a long stall start a few, not a burst.
      // After a long stall start a group or two, not a burst.
      this.owed = Math.min(this.owed + curlRate(air.strength, air.exposure, air.grey) * dt, CURL.group[1] * 2)
      while (this.owed >= 1) this.owed -= this.spawnAhead(camera, air)
      if (this.gusted) this.spawnRound(camera, this.gust)
    }
    this.gusted = false
    let live = 0
    for (let i = 0; i < CURL.max; i++) {
      if (this.busy(i)) live++
      // Emptied once done: the shader's clock wraps, and a kept life would draw it again a wrap later.
      else if (this.look.array[i * 4]! > 0) this.empty(i)
    }
    this.live = live
    this.mesh.visible = live > 0
  }

  private empty(i: number): void {
    const s = this.shape.array as Float32Array
    s[i * 4] = CURL.lead[0]
    s[i * 4 + 1] = CURL.turn[0]
    s[i * 4 + 2] = CURL.tighten[0]
    s[i * 4 + 3] = CURL.natural[0]
    ;(this.look.array as Float32Array)[i * 4] = -1
    this.shape.needsUpdate = true
    this.look.needsUpdate = true
  }

  /** True while the slot's curl waits to start or lives. */
  private busy(i: number): boolean {
    const left = (this.ends[i]! - this.clock + CURL_TIME_WRAP) % CURL_TIME_WRAP
    return left > 0 && left <= this.look.array[i * 4]! + 1
  }

  private freeSlot(): number {
    for (let i = 0; i < CURL.max; i++) if (!this.busy(i)) return i
    return -1
  }

  private cameraAxes(camera: PerspectiveCamera): void {
    const e = camera.matrixWorld.elements
    this.right.set(e[0]!, e[1]!, e[2]!)
    this.up.set(e[4]!, e[5]!, e[6]!)
    this.forward.set(-e[8]!, -e[9]!, -e[10]!)
  }

  /** Starts a loose group of curls riding the wind together; returns how many curls of the rate it used. */
  private spawnAhead(camera: PerspectiveCamera, air: CurlAir): number {
    this.cameraAxes(camera)
    const speed = 3 + 9 * air.strength
    const life = CURL.life[0] + (CURL.life[1] - CURL.life[0]) * this.random()
    const depth = CURL.spawn[0] + (CURL.spawn[1] - CURL.spawn[0]) * this.random() ** 1.3
    const tanY = Math.tan((camera.fov * Math.PI) / 360)
    const tanX = tanY * camera.aspect
    const angle = this.random() * Math.PI * 2
    const off = 0.2 + this.random() * 0.7
    const sx = Math.cos(angle) * off * tanX * depth
    const sy = Math.sin(angle) * off * tanY * depth
    // It starts upwind of where it shows, so it drifts through.
    const back = speed * life * 0.4
    const p = camera.position
    const x = p.x + this.forward.x * depth + this.right.x * sx + this.up.x * sy - air.dirX * back
    let y = p.y + this.forward.y * depth + this.right.y * sx + this.up.y * sy
    const z = p.z + this.forward.z * depth + this.right.z * sx + this.up.z * sy - air.dirZ * back
    const gust = air.strength > 0 ? gustAt(this.noise, air.drift, air.strength, x, z) / air.strength : 0
    const gx = (this.heightAt(x + SLOPE_STEP, z) - this.heightAt(x - SLOPE_STEP, z)) / (2 * SLOPE_STEP)
    const gz = (this.heightAt(x, z + SLOPE_STEP) - this.heightAt(x, z - SLOPE_STEP)) / (2 * SLOPE_STEP)
    const rise = windwardRise(gx, gz, air.dirX, air.dirZ)
    // More in a gust than in a lull, and more where the air climbs a slope.
    if (this.random() > (0.5 + 0.5 * gust) * (0.85 + 0.15 * Math.max(rise, 0) / 0.6)) return 1
    const ground = this.floorAt(x, z)
    y = Math.max(y, ground + 1.5 + this.random() * 4)
    if (!Number.isFinite(x + y + z)) return 1
    let shade = 0
    if (y - ground < SHADE_REACH) {
      const n = Math.hypot(gx, 1, gz)
      const lit = (-gx * air.sun.x + air.sun.y - gz * air.sun.z) / n
      shade = 1 - Math.min(Math.max((lit - 0.05) / 0.25, 0), 1)
    }
    const m = Math.hypot(air.dirX, rise, air.dirZ) || 1
    // Mostly rolling up, as air does over the ground; a group rolls the same way.
    const sense = this.random() < 0.75 ? 1 : -1
    const count = CURL.group[0] + Math.floor(this.random() * (CURL.group[1] - CURL.group[0] + 1))
    const spread = CURL.groupSpread
    for (let k = 0; k < count; k++) {
      const cx = k === 0 ? x : x + (this.random() - 0.5) * spread - air.dirX * this.random() * spread
      const cy = k === 0 ? y : Math.max(y + (this.random() - 0.5) * spread * 0.6, ground + 1)
      const cz = k === 0 ? z : z + (this.random() - 0.5) * spread - air.dirZ * this.random() * spread
      if (Math.hypot(cx - p.x, cy - p.y, cz - p.z) < CURL.near + 0.5) continue
      const natural = CURL.natural[0] + (CURL.natural[1] - CURL.natural[0]) * this.random()
      const delay = k === 0 ? 0 : this.random() * CURL.groupStagger
      this.write(cx, cy, cz, delay, air.dirX / m, rise / m, air.dirZ / m, speed * (0.9 + 0.2 * this.random()), life, natural, shade, sense, 1)
    }
    return count
  }

  /**
   * A burst of curls beside the eagle over the tailwind's first second,
   * each starting where the eagle will be then and streaming past it.
   */
  private spawnRound(camera: PerspectiveCamera, gust: CurlGust): void {
    const speed = Math.hypot(gust.vx, gust.vy, gust.vz)
    if (speed < 1) return
    const fx = gust.vx / speed
    const fy = gust.vy / speed
    const fz = gust.vz / speed
    const flat = Math.hypot(fx, fz) || 1
    const sideX = -fz / flat
    const sideZ = fx / flat
    const p = camera.position
    const count = TAILWIND_CURLS[0] + Math.floor(this.random() * (TAILWIND_CURLS[1] - TAILWIND_CURLS[0] + 1))
    for (let k = 0; k < count; k++) {
      const delay = ((k + this.random() * 0.5) * TAILWIND_SECONDS) / count
      const side = (k % 2 === 0 ? 1 : -1) * (1.5 + this.random() * 3)
      const lift = (this.random() - 0.4) * 2.7
      // The camera follows close behind the eagle, so a curl beside it may sit in the near fade; it moves ahead until clear of it.
      let along = speed * delay - 1 + this.random() * 5
      const eyeX = p.x + gust.vx * delay
      const eyeY = p.y + gust.vy * delay
      const eyeZ = p.z + gust.vz * delay
      for (let step = 0; step < 8 && Math.hypot(gust.x + fx * along + sideX * side - eyeX, gust.y + fy * along + lift - eyeY, gust.z + fz * along + sideZ * side - eyeZ) < TAILWIND_CLEAR; step++) along += 1.5
      const x = gust.x + fx * along + sideX * side
      const y = Math.max(gust.y + fy * along + lift, this.floorAt(x, gust.z + fz * along + sideZ * side) + 1)
      const z = gust.z + fz * along + sideZ * side
      if (!Number.isFinite(x + y + z) || Math.hypot(x - eyeX, y - eyeY, z - eyeZ) < CURL.near + 0.5) continue
      const life = 0.9 + this.random() * 0.4
      this.write(x, y, z, delay, fx, fy, fz, speed * TAILWIND_OVERTAKE, life, 1.2 + this.random() * 0.8, 0, this.random() < 0.7 ? 1 : -1, 0)
    }
  }

  private write(
    x: number, y: number, z: number, delay: number, dx: number, dy: number, dz: number, speed: number,
    life: number, natural: number, shade: number, sense: number, middleFade: number,
  ): void {
    const slot = this.freeSlot()
    if (slot < 0) return
    const shape = curlShape(this.random(), this.random(), this.random(), this.random(), sense, this.shapeNow)
    const birth = (this.clock + delay) % CURL_TIME_WRAP
    const k = slot * 4
    const o = this.origin.array as Float32Array
    const m = this.motion.array as Float32Array
    const s = this.shape.array as Float32Array
    const l = this.look.array as Float32Array
    o[k] = x
    o[k + 1] = y
    o[k + 2] = z
    o[k + 3] = birth
    m[k] = dx
    m[k + 1] = dy
    m[k + 2] = dz
    m[k + 3] = speed
    s[k] = shape.lead
    s[k + 1] = shape.turn * shape.sense
    s[k + 2] = shape.tighten
    s[k + 3] = natural
    l[k] = life
    l[k + 1] = shade
    l[k + 2] = this.random()
    l[k + 3] = middleFade
    this.ends[slot] = (birth + life) % CURL_TIME_WRAP
    this.origin.needsUpdate = true
    this.motion.needsUpdate = true
    this.shape.needsUpdate = true
    this.look.needsUpdate = true
  }

  /** The live curls' starts and natural lengths, for the tests: world x, y, z and metres. */
  starts(): { x: number; y: number; z: number; natural: number; turn: number; lead: number }[] {
    const out: { x: number; y: number; z: number; natural: number; turn: number; lead: number }[] = []
    const o = this.origin.array
    const s = this.shape.array
    for (let i = 0; i < CURL.max; i++) {
      if (!this.busy(i)) continue
      out.push({ x: o[i * 4]!, y: o[i * 4 + 1]!, z: o[i * 4 + 2]!, natural: s[i * 4 + 3]!, turn: Math.abs(s[i * 4 + 1]!), lead: s[i * 4]! })
    }
    return out
  }

  dispose(): void {
    this.mesh.removeFromParent()
    this.geometry.dispose()
    this.handle.dispose()
  }
}
