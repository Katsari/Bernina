/**
 * Photo mode: the world holds still while a free camera frames the shot,
 * slowly, within a few metres of where the view was (or of the seat), with
 * a lens from wide to long, a filter shown live on screen and a frame. The
 * shot's finish (filter, poster painting, frame) is drawn onto the copied
 * frame here. While active, input on the canvas is taken in the capture
 * phase at `window` and stopped there, so the flyer and the page never see
 * it; key releases pass through, so a key held on entry is not left held.
 */
import { Matrix4, Quaternion, Vector3, type PerspectiveCamera, type Texture, type WebGPURenderer } from 'three/webgpu'
import type { CameraName } from '../../api/state'
import type { FlightControls } from '../../flight/flyer'
import { PhotoCamera, PHOTO_REACH_FREE, PHOTO_REACH_SEAT } from '../../photo/camera'
import { finishPhoto, lastFinish, type PhotoFinishing, type SceneMask } from '../../photo/finish'
import { DEFAULT_INTENSITY, filterMatrix, matrixColumns, type PhotoFilter, type PhotoFrame, type PhotoLook } from '../../photo/look'
import { lookPoint, PlaceNames, PLACES_PATH, type PlacesFile } from '../../photo/places'
import { lakeSurfaceAt } from '../../underwater/view'
import type { FetchBytes } from '../../terrain/heightfield'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { FrameContext, System, SystemContext } from '../system'
import { lastPoster, paintPoster } from './poster'
import { renderSceneMask } from './scene-mask'
import { FocusProbe } from './focus-probe'
import { dofScale, DOF_MAX, DEFAULT_APERTURE, clampAperture } from '../../photo/depth-of-field'

/** Slow, for framing, not travel. */
const MOVE_SPEED = 4
const SEAT_SPEED = 0.4
/** Arrow keys turn this fast at 60 degrees of view, radians per second; a longer lens turns slower. */
const TURN_RATE = 0.7
const ZOOM_RATE = 1.8
const PAN_METRES = 0.04
const PLACE_EVERY = 0.25

const INTENSITY_KEY = 'bernina.photoIntensity.v1'
/** CSS pixels a press may move and still count as a tap to focus, not a drag. */
const TAP_SLOP = 5

const MOVE_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE',
  'Space', 'ShiftLeft', 'ShiftRight',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Minus', 'Equal', 'NumpadSubtract', 'NumpadAdd',
])

/** What photo mode asks of the missions, which take and keep the shot. */
export interface PhotoHooks {
  shoot(finishing: PhotoFinishing): void
  closePhoto(): void
  /** True while the last photo's result is on screen. */
  photoShown(): boolean
}

export interface PhotoOptions {
  hooks: PhotoHooks
  /** The flight's controls, for the gamepad: the left stick looks, the right moves, the triggers zoom. */
  pad(): FlightControls | null
  fetchBytes: FetchBytes
  /** The scene depth of the frame just drawn, for the poster's lines; null leaves them to the colours alone. */
  sceneDepth(): Texture | null
}

/** For the HUD's toolbar; `view` counts changes of the framing. */
export interface PhotoReadout {
  active: boolean
  frame: PhotoFrame
  filter: PhotoFilter
  intensity: number
  /** Vertical, degrees, rounded to half a degree. */
  fov: number
  place: string
  view: number
  /** The lens's f-number. */
  aperture: number
  /** Metres to the plane in focus, Infinity at infinity. */
  focus: number
}

export interface PhotoDebug {
  active(): boolean
  pose(): { x: number; y: number; z: number; yaw: number; pitch: number; fov: number; reach: number; fromOrigin: number }
  move(forward: number, right: number, up: number): void
  /** Focuses on what is at (`u`, `v`) of the frame, 0 to 1 from the top left, as a tap does; resolves to the metres found. */
  focusAt(u: number, v: number): Promise<number>
  place(): string
  lastFinish(): typeof lastFinish & typeof lastPoster
}

function axis(minus: boolean, plus: boolean): number {
  return (plus ? 1 : 0) - (minus ? 1 : 0)
}

function isField(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement
}

function readIntensity(): number {
  try {
    const v = Number(localStorage.getItem(INTENSITY_KEY) ?? NaN)
    return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : DEFAULT_INTENSITY
  } catch {
    return DEFAULT_INTENSITY
  }
}

export class PhotoSystem implements System {
  readonly name = 'photo'
  readonly readout: PhotoReadout
  readonly look: PhotoLook
  places: PlaceNames | null = null
  private sincePlace = 0
  private lastView = ''
  private lastNow = -1
  private readonly forward = new Vector3()
  readonly view = new PhotoCamera()
  private readonly held = new Set<string>()
  private readonly savedPosition = new Vector3()
  private readonly savedQuaternion = new Quaternion()
  private savedFov = 60
  private groundAt: ((x: number, z: number) => number) | null = null
  private dragging = false
  private lastX = 0
  private lastY = 0
  private readonly touches: { id: number; x: number; y: number }[] = []
  private pinch = 0
  private midX = 0
  private midY = 0
  private live: { camera: PerspectiveCamera; canvas: HTMLCanvasElement; floorAt: (x: number, z: number) => number; renderer: WebGPURenderer | null; uniforms: FrameUniforms; lakeAt: (x: number, z: number) => number } | null = null
  private readonly filterShown = new Matrix4()
  private disposed = false
  private probe: FocusProbe | null = null
  /** A point to focus on at the next frame, 0 to 1 from the top left. */
  private focusWanted: { u: number; v: number; done: ((metres: number) => void) | null } | null = null
  private pressX = 0
  private pressY = 0
  private pressMoved = false

  constructor(private readonly options: PhotoOptions, start: { frame: PhotoFrame; filter: PhotoFilter }) {
    this.look = { frame: start.frame, filter: start.filter, intensity: readIntensity(), title: '', place: '', palette: [] }
    this.readout = { active: false, frame: start.frame, filter: start.filter, intensity: this.look.intensity, fov: 60, place: '', view: 0, aperture: DEFAULT_APERTURE, focus: Infinity }
  }

  get active(): boolean {
    return this.readout.active
  }

  async init(context: SystemContext): Promise<void> {
    const data = context.data
    this.live = { camera: context.camera, canvas: context.canvas, floorAt: context.floorAt, renderer: context.renderer, uniforms: context.uniforms, lakeAt: lakeSurfaceAt(data.atlas) }
    const places = new PlaceNames(data.line.stations, { names: data.lakes.header.names, coords: data.lakes.metres('coords'), offsets: data.lakes.raw.offsets as Int32Array })
    this.places = places
    // Names only; a failed fetch leaves the stations and lakes to name photos.
    this.options
      .fetchBytes(PLACES_PATH)
      .then((bytes) => {
        if (!this.disposed) places.addPoints(JSON.parse(new TextDecoder().decode(bytes)) as PlacesFile)
      })
      .catch(() => {})
  }

  /** The place under the middle of the view, '' when none is near. */
  placeInView(): string {
    const live = this.live
    if (!live || !this.places) return ''
    live.camera.getWorldDirection(this.forward)
    const at = lookPoint(live.camera.position, this.forward, live.floorAt)
    return this.places.nameAt(at.x, at.z)
  }

  /** `camera` is the view photo mode starts from; from a seat the camera stays within reach of it. */
  enter(camera: CameraName): void {
    const live = this.live
    if (this.active || !live) return
    const seat = camera === 'ride'
    this.savedPosition.copy(live.camera.position)
    this.savedQuaternion.copy(live.camera.quaternion)
    this.savedFov = live.camera.fov
    this.view.enter(live.camera, seat ? PHOTO_REACH_SEAT : PHOTO_REACH_FREE)
    this.groundAt = seat ? null : live.floorAt
    this.readout.active = true
    this.lastNow = -1
    this.held.clear()
    this.touches.length = 0
    this.dragging = false
    addEventListener('keydown', this.keyDown, { capture: true })
    addEventListener('keyup', this.keyUp)
    addEventListener('blur', this.blur)
    addEventListener('touchstart', this.touchStart, { capture: true, passive: false })
    addEventListener('touchmove', this.touchMove, { capture: true, passive: false })
    addEventListener('touchend', this.touchEnd, { capture: true })
    addEventListener('touchcancel', this.touchEnd, { capture: true })
    addEventListener('mousedown', this.mouseDown, { capture: true })
    addEventListener('mousemove', this.mouseMove)
    addEventListener('mouseup', this.mouseUp)
    addEventListener('click', this.click, { capture: true })
    addEventListener('wheel', this.wheel, { capture: true, passive: false })
    document.addEventListener('pointerlockchange', this.unlock)
    this.publish(true)
    this.lastView = ''
    this.findPlace()
    this.unlock()
    // The subject is most often in the middle of the view.
    this.focusWanted = { u: 0.5, v: 0.5, done: null }
  }

  exit(): void {
    const live = this.live
    if (!this.active || !live) return
    this.readout.active = false
    removeEventListener('keydown', this.keyDown, { capture: true })
    removeEventListener('keyup', this.keyUp)
    removeEventListener('blur', this.blur)
    removeEventListener('touchstart', this.touchStart, { capture: true })
    removeEventListener('touchmove', this.touchMove, { capture: true })
    removeEventListener('touchend', this.touchEnd, { capture: true })
    removeEventListener('touchcancel', this.touchEnd, { capture: true })
    removeEventListener('mousedown', this.mouseDown, { capture: true })
    removeEventListener('mousemove', this.mouseMove)
    removeEventListener('mouseup', this.mouseUp)
    removeEventListener('click', this.click, { capture: true })
    removeEventListener('wheel', this.wheel, { capture: true })
    document.removeEventListener('pointerlockchange', this.unlock)
    // The cameras rewrite the pose on their next update; the field of view
    // only the flight camera rewrites, so it is put back here for all.
    live.camera.position.copy(this.savedPosition)
    live.camera.quaternion.copy(this.savedQuaternion)
    live.camera.fov = this.savedFov
    live.camera.updateProjectionMatrix()
    live.camera.updateMatrixWorld()
    this.showFilter(false)
    this.showFocus(false)
    this.focusWanted = null
  }

  /** Takes the shot from the next drawn frame, finished with the current look. */
  shoot(): void {
    if (!this.active) return
    const look: PhotoLook = { ...this.look, palette: [...this.look.palette] }
    this.options.hooks.shoot({ look, finish: (photo, place) => this.finish(photo, { ...look, place }) })
  }

  /**
   * Called in the frame of the shot, before any await, so the scene mask is
   * drawn from the camera that took it.
   */
  private finish(photo: HTMLCanvasElement, look: PhotoLook): Promise<void> {
    const live = this.live
    const renderer = live?.renderer ?? null
    let mask: Promise<SceneMask | null> | null = null
    let maskSize = ''
    const painter = async (canvas: HTMLCanvasElement, intensity: number): Promise<number> => {
      if (!renderer || !live) return 0
      return paintPoster(renderer, canvas, intensity, (w, h) => (mask && maskSize === `${w}x${h}` ? mask : Promise.resolve(null)))
    }
    const depth = this.options.sceneDepth()
    // Under water the view is not the scene the depth describes.
    if (look.filter === 'poster' && renderer && live && depth && live.uniforms.underwater.value < 0.5) {
      const ww = Math.min(photo.width, 1280)
      const wh = Math.max(1, Math.round((ww * photo.height) / photo.width))
      maskSize = `${ww}x${wh}`
      mask = renderSceneMask(renderer, depth, live.camera, ww, wh, live.lakeAt).catch(() => null)
    }
    return finishPhoto(photo, look, painter).then(() => undefined)
  }

  set(change: { frame?: PhotoLook['frame']; filter?: PhotoLook['filter']; intensity?: number; title?: string; fov?: number; aperture?: number; focus?: number }): void {
    const look = this.look
    if (change.frame) look.frame = this.readout.frame = change.frame
    if (change.filter) look.filter = this.readout.filter = change.filter
    if (change.intensity !== undefined) {
      look.intensity = this.readout.intensity = Math.max(0, Math.min(1, change.intensity))
      try {
        localStorage.setItem(INTENSITY_KEY, String(look.intensity))
      } catch {
        // Blocked storage: the choice lasts for this visit.
      }
    }
    if (change.title !== undefined) look.title = change.title
    if (change.fov !== undefined) this.view.setFov(change.fov)
    if (change.aperture !== undefined) this.readout.aperture = clampAperture(change.aperture)
    if (change.focus !== undefined) this.setFocus(change.focus)
    this.publish(false)
  }

  private setFocus(metres: number): void {
    this.readout.focus = metres > 0 ? metres : Infinity
  }

  update(frame: FrameContext): void {
    if (!this.active || !this.live) return
    // The world's clock stands still in photo mode, so the framing keeps its own.
    const dt = this.lastNow < 0 ? 0 : Math.min((frame.now - this.lastNow) / 1000, 0.1)
    this.lastNow = frame.now
    const h = this.held
    const view = this.view
    if (h.size > 0) {
      const speed = (view.reach === PHOTO_REACH_SEAT ? SEAT_SPEED : MOVE_SPEED) * dt
      const lift = axis(h.has('ShiftLeft') || h.has('ShiftRight') || h.has('KeyQ'), h.has('Space') || h.has('KeyE'))
      view.move(axis(h.has('KeyS'), h.has('KeyW')) * speed, axis(h.has('KeyA'), h.has('KeyD')) * speed, lift * speed, this.groundAt)
      const lens = view.fov / 60
      view.turn(-axis(h.has('ArrowLeft'), h.has('ArrowRight')) * TURN_RATE * lens * dt, axis(h.has('ArrowDown'), h.has('ArrowUp')) * TURN_RATE * lens * dt)
      // Minus widens the view, plus narrows it, as a zoom out and in.
      const zoom = axis(h.has('Equal') || h.has('NumpadAdd'), h.has('Minus') || h.has('NumpadSubtract'))
      if (zoom !== 0) view.setFov(view.fov * Math.pow(ZOOM_RATE, zoom * dt))
    }
    const c = this.options.pad()
    if (c && (c.padTurn !== 0 || c.padPitch !== 0 || c.padStrafe !== 0 || c.padLift !== 0 || c.padThrottle !== 0)) {
      const speed = (view.reach === PHOTO_REACH_SEAT ? SEAT_SPEED : MOVE_SPEED) * dt
      const lens = view.fov / 60
      view.turn(-c.padTurn * TURN_RATE * lens * dt, c.padPitch * TURN_RATE * lens * dt)
      view.move(c.padLift * speed, c.padStrafe * speed, 0, this.groundAt)
      if (c.padThrottle !== 0) view.setFov(view.fov * Math.pow(ZOOM_RATE, -c.padThrottle * dt))
    }
    view.apply(this.live.camera)
    this.live.camera.updateMatrixWorld()
    this.showFilter(true)
    this.showFocus(true)
    this.readFocus()
    this.publish(false)
    this.sincePlace += dt
    if (this.sincePlace >= PLACE_EVERY) this.findPlace()
  }

  /** Rounded so the HUD only updates on a visible change. */
  private publish(force: boolean): void {
    const fov = Math.round(this.view.fov * 2) / 2
    if (force || fov !== this.readout.fov) this.readout.fov = fov
  }

  private findPlace(): void {
    this.sincePlace = 0
    const v = this.view
    const key = `${v.position.x.toFixed(1)} ${v.position.y.toFixed(1)} ${v.position.z.toFixed(1)} ${v.yaw.toFixed(3)} ${v.pitch.toFixed(3)} ${v.fov.toFixed(1)}`
    if (key === this.lastView) return
    this.lastView = key
    this.readout.view++
    const cp = Math.cos(v.pitch)
    // A camera at yaw 0 looks down -Z; positive yaw turns it toward -X.
    this.forward.set(-Math.sin(v.yaw) * cp, Math.sin(v.pitch), -Math.cos(v.yaw) * cp)
    if (!this.places) return
    const at = lookPoint(v.position, this.forward, this.live!.floorAt)
    const place = this.places.nameAt(at.x, at.z)
    if (place !== this.look.place) this.look.place = this.readout.place = place
  }

  /** A lock granted after entry, from a click just before it, is given back too. */
  private readonly unlock = (): void => {
    if (this.active && document.pointerLockElement) document.exitPointerLock()
  }

  /** Radians per CSS pixel: the view moves with the finger at the current lens. */
  private dragScale(): number {
    const height = this.live?.canvas.clientHeight || innerHeight
    return (this.view.fov * Math.PI) / 180 / Math.max(height, 1)
  }

  private readonly keyDown = (event: KeyboardEvent): void => {
    const code = event.code
    // The page leaves photo mode on these, and Tab moves between the toolbar's controls.
    if (code === 'Escape' || code === 'KeyO' || code === 'Tab') return
    if (event.ctrlKey || event.metaKey || event.altKey) return
    event.stopPropagation()
    // A focused slider keeps its arrow keys; a focused button its Space and Enter.
    if (isField(event.target)) return
    if (event.target instanceof HTMLButtonElement && (code === 'Space' || code === 'Enter' || code === 'NumpadEnter')) return
    if (code === 'KeyP') {
      event.preventDefault()
      if (event.repeat) return
      if (this.options.hooks.photoShown()) this.options.hooks.closePhoto()
      else this.shoot()
      return
    }
    if (this.options.hooks.photoShown() || !MOVE_KEYS.has(code)) return
    event.preventDefault()
    this.held.add(code)
  }

  private readonly keyUp = (event: KeyboardEvent): void => {
    this.held.delete(event.code)
  }

  private readonly blur = (): void => {
    this.held.clear()
    this.dragging = false
  }

  private readonly mouseDown = (event: MouseEvent): void => {
    if (event.target !== this.live?.canvas) return
    event.stopPropagation()
    if (event.button !== 0) return
    event.preventDefault()
    this.dragging = true
    this.lastX = this.pressX = event.clientX
    this.lastY = this.pressY = event.clientY
    this.pressMoved = false
  }

  private readonly mouseMove = (event: MouseEvent): void => {
    if (!this.dragging) return
    if (Math.hypot(event.clientX - this.pressX, event.clientY - this.pressY) > TAP_SLOP) this.pressMoved = true
    if (!this.pressMoved) return
    const k = this.dragScale()
    this.view.turn((event.clientX - this.lastX) * k, (event.clientY - this.lastY) * k)
    this.lastX = event.clientX
    this.lastY = event.clientY
  }

  private readonly mouseUp = (event: MouseEvent): void => {
    if (this.dragging && !this.pressMoved) this.focusOnScreen(event.clientX, event.clientY)
    this.dragging = false
  }

  /** A press that did not move focuses on what is under it. */
  private focusOnScreen(clientX: number, clientY: number): void {
    const canvas = this.live?.canvas
    if (!canvas) return
    const box = canvas.getBoundingClientRect()
    if (box.width <= 0 || box.height <= 0) return
    this.focusWanted = { u: (clientX - box.left) / box.width, v: (clientY - box.top) / box.height, done: null }
  }

  /** A click on the canvas would ask the flyer for pointer lock. */
  private readonly click = (event: MouseEvent): void => {
    if (event.target === this.live?.canvas) event.stopPropagation()
  }

  private readonly wheel = (event: WheelEvent): void => {
    if (event.target !== this.live?.canvas) return
    event.preventDefault()
    event.stopPropagation()
    const lines = event.deltaMode === 1 ? event.deltaY * 30 : event.deltaY
    this.view.setFov(this.view.fov * Math.exp(lines * 0.0012))
  }

  private readonly touchStart = (event: TouchEvent): void => {
    if (event.target !== this.live?.canvas) return
    event.preventDefault()
    event.stopPropagation()
    for (const touch of event.changedTouches) {
      if (this.touches.length < 2) this.touches.push({ id: touch.identifier, x: touch.clientX, y: touch.clientY })
    }
    if (this.touches.length === 1) {
      this.pressX = this.touches[0]!.x
      this.pressY = this.touches[0]!.y
      this.pressMoved = false
    } else this.pressMoved = true
    this.resetPinch()
  }

  private readonly touchMove = (event: TouchEvent): void => {
    if (event.target !== this.live?.canvas) return
    event.preventDefault()
    event.stopPropagation()
    for (const touch of event.changedTouches) {
      const t = this.touches.find((p) => p.id === touch.identifier)
      if (!t) continue
      if (this.touches.length === 1) {
        if (Math.hypot(touch.clientX - this.pressX, touch.clientY - this.pressY) > TAP_SLOP) this.pressMoved = true
        const k = this.dragScale()
        if (this.pressMoved) this.view.turn((touch.clientX - t.x) * k, (touch.clientY - t.y) * k)
      }
      t.x = touch.clientX
      t.y = touch.clientY
    }
    if (this.touches.length === 2) {
      const a = this.touches[0]!
      const b = this.touches[1]!
      const d = Math.hypot(a.x - b.x, a.y - b.y)
      if (this.pinch > 0 && d > 0) this.view.setFov(this.view.fov * (this.pinch / d))
      const mx = (a.x + b.x) / 2
      const my = (a.y + b.y) / 2
      // Two fingers carry the camera: up the screen goes forward, sideways slides.
      const metres = this.view.reach === PHOTO_REACH_SEAT ? PAN_METRES * (SEAT_SPEED / MOVE_SPEED) : PAN_METRES
      this.view.move((this.midY - my) * metres, (this.midX - mx) * metres, 0, this.groundAt)
      this.pinch = d
      this.midX = mx
      this.midY = my
    }
  }

  private readonly touchEnd = (event: TouchEvent): void => {
    for (const touch of event.changedTouches) {
      const k = this.touches.findIndex((p) => p.id === touch.identifier)
      if (k < 0) continue
      if (this.touches.length === 1 && !this.pressMoved && event.type === 'touchend') this.focusOnScreen(touch.clientX, touch.clientY)
      this.touches.splice(k, 1)
    }
    this.resetPinch()
  }

  private resetPinch(): void {
    if (this.touches.length === 2) {
      const a = this.touches[0]!
      const b = this.touches[1]!
      this.pinch = Math.hypot(a.x - b.x, a.y - b.y)
      this.midX = (a.x + b.x) / 2
      this.midY = (a.y + b.y) / 2
    } else this.pinch = 0
  }

  /** Reads the depth under the point asked for, once the frame it was asked over is drawn. */
  private readFocus(): void {
    const wanted = this.focusWanted
    const live = this.live
    const depth = this.options.sceneDepth()
    if (!wanted || !live?.renderer || !depth) return
    this.probe ??= new FocusProbe(live.renderer)
    const u = Math.min(Math.max(wanted.u, 0), 1)
    const v = Math.min(Math.max(wanted.v, 0), 1)
    this.probe.read(depth, live.camera, u, v).then(
      (metres) => {
        if (metres === null || this.disposed || !this.active) return
        if (this.focusWanted === wanted) this.focusWanted = null
        this.setFocus(metres)
        wanted.done?.(this.readout.focus)
      },
      () => {
        if (this.focusWanted === wanted) this.focusWanted = null
      },
    )
  }

  /** The lens drawn on screen and so in the photo; off outside photo mode, so the output skips it. */
  private showFocus(on: boolean): void {
    const uniforms = this.live?.uniforms
    if (!uniforms) return
    uniforms.photoDofOn.value = on ? 1 : 0
    uniforms.photoFocusInverse.value = Number.isFinite(this.readout.focus) ? 1 / this.readout.focus : 0
    uniforms.photoDofScale.value = dofScale(this.view.fov, this.readout.aperture)
    uniforms.photoDofMax.value = DOF_MAX
  }

  /** The filter drawn on screen, so the view and the saved photo hold the same colours; identity outside photo mode. */
  private showFilter(on: boolean): void {
    const uniforms = this.live?.uniforms
    if (!uniforms) return
    if (on) this.filterShown.fromArray(matrixColumns(filterMatrix(this.look.filter, this.look.intensity)))
    else this.filterShown.identity()
    uniforms.photoFilter.value.copy(this.filterShown)
    uniforms.photoFilterOn.value = on ? 1 : 0
  }

  debugHooks(): PhotoDebug {
    return {
      active: () => this.active,
      pose: () => {
        const v = this.view
        return { x: v.position.x, y: v.position.y, z: v.position.z, yaw: v.yaw, pitch: v.pitch, fov: v.fov, reach: v.reach, fromOrigin: v.position.distanceTo(v.origin) }
      },
      move: (forward, right, up) => this.view.move(forward, right, up, this.groundAt),
      focusAt: (u, v) => new Promise((resolve) => (this.focusWanted = { u, v, done: resolve })),
      place: () => this.look.place,
      lastFinish: () => ({ ...lastFinish, ...lastPoster }),
    }
  }

  dispose(): void {
    this.disposed = true
    this.exit()
    this.probe?.dispose()
    this.probe = null
  }
}
