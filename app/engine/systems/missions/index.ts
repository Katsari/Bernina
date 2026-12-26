/**
 * Postcard spots, the animal sightings and the Journal. `think` tells the HUD
 * which spot is near and what it still needs; a shot copies the drawn canvas
 * right after the frame is drawn, while the canvas still holds it, checks
 * what is in frame, earns entries and stores the photo.
 */
import { Frustum, Matrix4, Sphere, Vector3, type PerspectiveCamera } from 'three/webgpu'
import { TrainPose } from '../../train/pose'
import type { TrainFleet } from '../../train/fleet'
import { toWorld } from '../../geo'
import type { AlbumPhoto, CameraName, JournalEntry, SpotNeed, Weather } from '../../api/state'
import { dayTimeOf, type TimeOfDay } from '../../weather/daylight'
import type { PhotoFinishing } from '../../photo/finish'
import { photoFileName, localDate } from '../../photo/names'
import { encodePhoto } from '../../photo/encode'
import { ANIMAL_ENTRIES, missingNeed, needWords, SPOTS, spotNeeds, type PostcardSpot, type Subject } from '../../missions/spots'
import { Album, type LegacyPhotos, type NewPhoto } from '../../missions/album'
import { photoStore } from '../../missions/idb'
import type { EngineEvents } from '../events'
import type { FrameContext, System, SystemContext } from '../system'

export { ANIMAL_ENTRIES, SPOTS, type PostcardSpot } from '../../missions/spots'

/** Farther, a car is a few pixels. */
export const TRAIN_RANGE = 3000
export const ANIMAL_RANGE = 150
/** Half the diagonal of the longest car body. Same as in `cameras/pose.ts`. */
const CAR_RADIUS = 9.2
const NEAR_FACTOR = 3
const NEAR_MIN = 400
const PHOTO_WIDTH = 1600
const PHOTO_MODE_WIDTH = 2560
/** Sharp in a grid card at a pixel ratio of 2. */
const THUMB_WIDTH = 480
const THUMB_HEIGHT = 270
const THUMB_QUALITY = 0.8

const PROGRESS_KEY = 'bernina.progress.v1'
const LEGACY_THUMB_PREFIX = 'bernina.thumb.'
const LEGACY_ALBUM_KEYS = ['bernina.album.v2', 'bernina.album.v1']

/** The last capture's steps in ms from the shutter frame; `blocked` is the time spent inside the frame itself. */
export const lastCapture = { blocked: 0, copy: 0, finish: 0, encoded: 0, shown: 0, stored: 0, width: 0, height: 0, bytes: 0, type: '', worker: false }

export type Species = 'ibex' | 'chamois' | 'dog' | 'cow' | 'eagle'

/** What the photo checks read of the animals. */
export interface MissionAnimals {
  readonly placed: boolean
  count(species: Species): number
  sphere(species: Species, index: number, out: Sphere): Sphere
  setDogClock(seconds: number): void
  restClock(station: 0 | 1): number
}

export interface ShotCheck {
  spot: string | null
  counts: boolean
  need: SpotNeed | ''
  missing: string
  train: boolean
  ibex: boolean
  chamois: boolean
  dog: boolean
  cow: boolean
  eagle: boolean
  /** Metres and degrees, to the matched spot or else to the nearest one. */
  distance: number
  angle: number
  nearest: string | null
}

export interface MissionStage {
  teleport(x: number, y: number, z: number, heading: number, pitch: number): void
  trainTimeNear(x: number, z: number): void
  camera(name: CameraName): void
  time(dayTime: number): void
  weather(weather: Weather): void
}

/** What a spot's needs are checked against, copied in by the binding. */
export interface MissionConditions {
  camera: CameraName
  time: TimeOfDay
  weather: Weather
}

/** The Journal and the spot readout for the HUD. Arrays are replaced whole on a change, never mutated. */
export interface MissionsReadout {
  spotNear: string
  spotAligned: boolean
  spotNeed: SpotNeed | ''
  /** An object URL of the last photo while its result shows, else ''. */
  photoUrl: string
  photoTitle: string
  photoResult: string
  journal: readonly JournalEntry[]
  album: readonly AlbumPhoto[]
}

export interface MissionsDebug {
  spots(): { id: string; subject: Subject; time?: string; weather?: string; camera?: string }[]
  stage(id: string): void
  check(): ShotCheck
  shoot(): void
  earned(): string[]
  stored(): Promise<{ id: string; starred: boolean; full: boolean; bytes: number; type: string }[]>
  timing(): typeof lastCapture
  reset(): Promise<void>
}

export interface MissionsOptions {
  /** The fleet, once the trains system has started; null leaves trains out of every frame. */
  trains: { readonly fleet: TrainFleet | null }
  /** The animals, null until they are made. */
  animals(): MissionAnimals | null
  /** Runs `read` once, right after the next frame is drawn, while the canvas still holds it. */
  readFrame(read: (canvas: HTMLCanvasElement) => void): void
  /** Moves the world for `__missions.stage`; null leaves staging out. */
  stage: MissionStage | null
}

interface SpotPose {
  spot: PostcardSpot
  position: Vector3
  look: Vector3
  reach: number
}

function readProgress(): Set<string> {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY)
    const list: unknown = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : [])
  } catch {
    // Storage blocked, full or corrupt: start empty rather than fail the page.
    return new Set()
  }
}

/** Version 2 held `{ url, place, date }`, version 1 bare data URLs; both newest first. */
function readLegacy(earned: Iterable<string>): LegacyPhotos {
  const isImage = (url: unknown): url is string => typeof url === 'string' && url.startsWith('data:image/')
  const legacy: LegacyPhotos = { album: [], cards: new Map() }
  try {
    const v2: unknown = JSON.parse(localStorage.getItem(LEGACY_ALBUM_KEYS[0]!) ?? 'null')
    const v1: unknown = JSON.parse(localStorage.getItem(LEGACY_ALBUM_KEYS[1]!) ?? 'null')
    if (Array.isArray(v2)) {
      for (const p of v2) {
        if (p && typeof p === 'object' && isImage(p.url)) legacy.album.push({ thumb: p.url, place: String(p.place ?? ''), date: String(p.date ?? '') })
      }
    } else if (Array.isArray(v1)) {
      for (const url of v1) if (isImage(url)) legacy.album.push({ thumb: url, place: '', date: '' })
    }
    for (const id of earned) {
      const thumb = localStorage.getItem(LEGACY_THUMB_PREFIX + id)
      if (isImage(thumb)) legacy.cards.set(id, thumb)
    }
  } catch {
  }
  return legacy
}

function dropLegacy(legacy: LegacyPhotos): void {
  try {
    for (const key of LEGACY_ALBUM_KEYS) localStorage.removeItem(key)
    for (const id of legacy.cards.keys()) localStorage.removeItem(LEGACY_THUMB_PREFIX + id)
  } catch {
    // Left in place; the move skips photos already in the store.
  }
}

export class MissionsSystem implements System {
  readonly name = 'missions'
  readonly readout: MissionsReadout = { spotNear: '', spotAligned: false, spotNeed: '', photoUrl: '', photoTitle: '', photoResult: '', journal: [], album: [] }
  /** Copied in by the binding. */
  readonly conditions: MissionConditions = { camera: 'fly', time: 'noon', weather: 'clear' }
  /** Names the place in view for a plain photo; the photo system sets it once the place names load. */
  placeInView: () => string = () => ''
  private readonly poses: SpotPose[]
  private readonly earned: Set<string>
  readonly album: Album
  private readonly notices: string[] = []
  private camera: PerspectiveCamera | null = null
  private events: EngineEvents | null = null
  private groundAt: (x: number, z: number) => number = () => -Infinity
  private pose: TrainPose | null = null
  /** The finish of the shot waiting for the next drawn frame; undefined when none waits. */
  private pending: PhotoFinishing | null | undefined = undefined
  private shots = 0
  private readonly frustum = new Frustum()
  private readonly projection = new Matrix4()
  private readonly sphere = new Sphere()
  private readonly forward = new Vector3()
  private readonly probe = new Vector3()
  private readonly keyDown = (event: KeyboardEvent): void => {
    if (event.code !== 'KeyP' || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return
    event.preventDefault()
    if (this.readout.photoUrl) this.closePhoto()
    else this.request(null)
  }

  constructor(private readonly options: MissionsOptions) {
    this.poses = SPOTS.map((spot) => {
      const at = toWorld(spot.lat, spot.lon, spot.elevation)
      const to = toWorld(spot.lookLat, spot.lookLon, spot.lookElevation)
      const position = new Vector3(at.x, at.y, at.z)
      const look = new Vector3(to.x - at.x, to.y - at.y, to.z - at.z)
      const reach = look.length()
      return { spot, position, look: look.normalize(), reach }
    })
    this.earned = readProgress()
    this.album = new Album(photoStore(), () => this.publish())
    this.publish()
  }

  async init(context: SystemContext): Promise<void> {
    this.camera = context.camera
    this.events = context.events
    this.groundAt = context.heightAt
    const fleet = this.options.trains.fleet
    this.pose = fleet ? new TrainPose(fleet) : null
    const legacy = readLegacy(this.earned)
    this.album
      .load(legacy)
      .then((safe) => {
        if (safe) dropLegacy(legacy)
      })
      .catch(() => {})
    addEventListener('keydown', this.keyDown)
  }

  /**
   * Takes a photo from the next drawn frame. `finishing` is photo mode's
   * look and finish, null for a plain photo. A second press before that
   * frame is ignored.
   */
  request(finishing: PhotoFinishing | null): void {
    if (this.pending !== undefined) return
    this.pending = finishing
    this.events?.emit('shutterPressed', {})
  }

  closePhoto(): void {
    if (this.readout.photoUrl) URL.revokeObjectURL(this.readout.photoUrl)
    this.readout.photoUrl = ''
  }

  /** The oldest notice not yet shown, or '' when none waits. */
  takeNotice(): string {
    return this.notices.shift() ?? ''
  }

  update(): void {
    if (this.pending === undefined) return
    const finishing = this.pending
    this.pending = undefined
    this.options.readFrame((canvas) => this.capture(canvas, finishing))
  }

  tick(): void {
    this.think()
  }

  private think(): void {
    const camera = this.camera
    if (!camera) return
    const cam = camera.position
    camera.getWorldDirection(this.forward)
    let near: SpotPose | null = null
    let aligned = false
    let nearest = Infinity
    for (const pose of this.poses) {
      if (this.earned.has(pose.spot.id)) continue
      const d = cam.distanceTo(pose.position)
      const range = Math.max(pose.spot.positionTolerance * NEAR_FACTOR, NEAR_MIN)
      if (d > range || d >= nearest) continue
      nearest = d
      near = pose
      aligned = d <= pose.spot.positionTolerance && this.angleTo(pose) <= pose.spot.angleTolerance
    }
    let need: SpotNeed | '' = ''
    if (near) {
      const subject = near.spot.subject
      // The frustum test runs only while aligned: before that the frame is
      // not the postcard's, and it costs sight-line probes.
      let inFrame: boolean | null = null
      if (aligned && subject !== 'none') {
        this.updateFrustum(camera)
        inFrame = subject === 'train' ? this.trainInFrame(camera) : this.animalInFrame(camera, subject)
      }
      need = missingNeed(near.spot, this.conditions, inFrame)
    }
    this.readout.spotNear = near?.spot.title ?? ''
    this.readout.spotAligned = aligned
    this.readout.spotNeed = need
  }

  private updateFrustum(camera: PerspectiveCamera): void {
    camera.updateMatrixWorld()
    this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    this.frustum.setFromProjectionMatrix(this.projection)
  }

  private angleTo(pose: SpotPose): number {
    const cos = Math.min(1, Math.max(-1, this.forward.dot(pose.look)))
    return (Math.acos(cos) * 180) / Math.PI
  }

  check(): ShotCheck {
    const camera = this.camera!
    this.updateFrustum(camera)
    camera.getWorldDirection(this.forward)
    const result: ShotCheck = {
      spot: null,
      counts: false,
      need: '',
      missing: '',
      train: this.trainInFrame(camera),
      ibex: this.animalInFrame(camera, 'ibex'),
      chamois: this.animalInFrame(camera, 'chamois'),
      dog: this.animalInFrame(camera, 'dog'),
      cow: this.animalInFrame(camera, 'cow'),
      eagle: this.animalInFrame(camera, 'eagle'),
      distance: Infinity,
      angle: 180,
      nearest: null,
    }
    // The nearest spot whose tolerances hold wins; unearned spots first, so
    // standing where two overlap never hides the new one.
    let best: SpotPose | null = null
    let bestKey = Infinity
    let nearestD = Infinity
    let nearestA = 180
    for (const pose of this.poses) {
      const d = camera.position.distanceTo(pose.position)
      const a = this.angleTo(pose)
      if (d < nearestD) {
        nearestD = d
        nearestA = a
        result.nearest = pose.spot.id
      }
      if (d > pose.spot.positionTolerance || a > pose.spot.angleTolerance) continue
      const key = d + (this.earned.has(pose.spot.id) ? 1e6 : 0)
      if (key < bestKey) {
        bestKey = key
        best = pose
        result.distance = d
        result.angle = a
      }
    }
    if (!best) {
      result.distance = nearestD
      result.angle = nearestA
      return result
    }
    const spot = best.spot
    result.spot = spot.id
    result.need = missingNeed(spot, this.conditions, spot.subject === 'none' ? null : result[spot.subject])
    // Lower case: the photo result puts it mid-sentence, "close, but come back in snow".
    const words = result.need ? needWords(result.need) : ''
    result.missing = words.charAt(0).toLowerCase() + words.slice(1)
    result.counts = result.need === ''
    return result
  }

  private trainInFrame(camera: PerspectiveCamera): boolean {
    const pose = this.pose
    if (!pose) return false
    for (let t = 0; t < pose.trains.positions.length; t++) {
      if (!pose.trains.positions[t]!.active) continue
      for (let c = 0; c < pose.carCount(t); c++) {
        pose.carCentre(t, c, this.sphere.center)
        this.sphere.radius = CAR_RADIUS
        if (this.framed(camera, this.sphere, TRAIN_RANGE)) return true
      }
    }
    return false
  }

  private animalInFrame(camera: PerspectiveCamera, species: Species): boolean {
    const animals = this.options.animals()
    if (!animals?.placed) return false
    for (let k = 0; k < animals.count(species); k++) {
      if (this.framed(camera, animals.sphere(species, k, this.sphere), ANIMAL_RANGE)) return true
    }
    return false
  }

  private framed(camera: PerspectiveCamera, sphere: Sphere, range: number): boolean {
    const eye = camera.position
    if (eye.distanceTo(sphere.center) > range) return false
    for (const plane of this.frustum.planes) {
      if (plane.distanceToPoint(sphere.center) < sphere.radius) return false
    }
    // The last tenth is left out: near the subject the sight line meets the ground it stands on.
    for (let k = 1; k < 36; k++) {
      this.probe.lerpVectors(eye, sphere.center, k / 40)
      if (this.probe.y < this.groundAt(this.probe.x, this.probe.z) + 0.3) return false
    }
    return true
  }

  private capture(source: HTMLCanvasElement, finishing: PhotoFinishing | null): void {
    const started = performance.now()
    const since = () => performance.now() - started
    const result = this.check()
    const scale = Math.min(1, (finishing ? PHOTO_MODE_WIDTH : PHOTO_WIDTH) / source.width)
    const photo = document.createElement('canvas')
    photo.width = Math.round(source.width * scale)
    photo.height = Math.round(source.height * scale)
    // Kept on the CPU: the encoder reads every pixel back.
    const context = photo.getContext('2d', { alpha: false, willReadFrequently: true })
    if (!context) return
    context.drawImage(source, 0, 0, photo.width, photo.height)
    lastCapture.copy = since()
    const spot = SPOTS.find((s) => s.id === result.spot)
    const place = spot && result.counts ? spot.title : finishing ? finishing.look.place : this.placeInView()
    const now = new Date()
    const date = localDate(now)
    // Started now, in the frame of the shot: photo mode's finish may draw the scene again from this camera.
    const finished = finishing ? finishing.finish(photo, place) : Promise.resolve()
    const shot: NewPhoto = { place, date, time: now.getTime(), thumb: '' }
    this.shots++

    const earnedNow: string[] = []
    if (result.counts && result.spot && !this.earned.has(result.spot)) earnedNow.push(result.spot)
    for (const animal of ANIMAL_ENTRIES) {
      if (result[animal.subject] && !this.earned.has(animal.id)) earnedNow.push(animal.id)
    }
    for (const id of earnedNow) this.earn(id)
    // A postcard keeps its latest photo that counts; an animal keeps the one that found it.
    const photographed = [...earnedNow]
    if (result.counts && result.spot && !photographed.includes(result.spot)) photographed.push(result.spot)

    const names = earnedNow.map((id) => SPOTS.find((s) => s.id === id)?.title ?? ANIMAL_ENTRIES.find((a) => a.id === id)!.title)
    let message: string
    if (names.length > 0) message = `New in the journal: ${names.join(', ')}.`
    else if (spot && result.counts) message = `${spot.title}: the journal's postcard is now this photo.`
    else if (spot) message = `${spot.title}: close, but ${result.missing}.`
    else message = finishing ? '' : 'A photo. No postcard spot here.'
    if (finishing) message = message ? `${message} Also under Photos.` : 'Saved in the journal, under Photos.'

    const name = photoFileName(place, date, finishing ? 'png' : 'jpg')
    Object.assign(lastCapture, { width: photo.width, height: photo.height, encoded: 0, shown: 0, stored: 0 })
    lastCapture.blocked = since()
    finished
      .then(() => {
        lastCapture.finish = since()
        return encodePhoto(photo, finishing ? 'image/png' : 'image/jpeg', 0.92, { width: THUMB_WIDTH, height: THUMB_HEIGHT, quality: THUMB_QUALITY })
      })
      .then(({ blob, thumb, worker }) => {
        Object.assign(lastCapture, { encoded: since(), bytes: blob.size, type: blob.type, worker })
        shot.thumb = thumb
        if (this.readout.photoUrl) URL.revokeObjectURL(this.readout.photoUrl)
        const url = URL.createObjectURL(blob)
        this.readout.photoUrl = url
        this.readout.photoTitle = name
        this.readout.photoResult = message
        lastCapture.shown = since()
        const saved = photographed.map((id) => this.album.setCard(id, shot, blob))
        if (finishing) saved.push(this.album.addShot(shot, blob))
        Promise.all(saved)
          .finally(() => (lastCapture.stored = since()))
          .then((notes) => this.tell(url, [...new Set(notes.filter(Boolean))].join(' ')))
          .catch(() => this.tell(url, 'This photo could not be kept in the journal. Download it now.'))
      })
      .catch((error: unknown) => console.warn('photo failed:', error))
  }

  private tell(url: string, note: string): void {
    if (!note) return
    if (this.readout.photoUrl === url) this.readout.photoResult = `${this.readout.photoResult} ${note}`
    else this.notices.push(note)
  }

  private earn(id: string): void {
    this.earned.add(id)
    try {
      localStorage.setItem(PROGRESS_KEY, JSON.stringify([...this.earned]))
    } catch {
      // Progress then lasts only for this visit.
    }
    this.publish()
  }

  private publish(): void {
    const photoOf = (id: string) => {
      const card = this.earned.has(id) ? this.album.cards.get(id) : undefined
      return { thumb: card?.thumb ?? '', photo: card?.id ?? '', full: card?.full ?? false, date: card?.date ?? '' }
    }
    const entries: JournalEntry[] = SPOTS.map((spot) => ({
      id: spot.id,
      kind: 'postcard',
      title: spot.title,
      hint: spot.hint,
      earned: this.earned.has(spot.id),
      ...photoOf(spot.id),
      needs: spotNeeds(spot),
    }))
    for (const animal of ANIMAL_ENTRIES) {
      entries.push({
        id: animal.id,
        kind: 'animal',
        title: animal.title,
        hint: animal.hint,
        earned: this.earned.has(animal.id),
        ...photoOf(animal.id),
        needs: [],
      })
    }
    this.readout.journal = entries
    this.readout.album = this.album.shots.map((p) => ({ id: p.id, thumb: p.thumb, full: p.full, starred: p.starred, place: p.place, date: p.date }))
  }

  private stage(id: string): void {
    const pose = this.poses.find((p) => p.spot.id === id)
    const hooks = this.options.stage
    if (!pose || !hooks) throw new Error(`cannot stage ${id}`)
    const spot = pose.spot
    hooks.camera('fly')
    if (spot.time) hooks.time(dayTimeOf(spot.time))
    if (spot.weather) hooks.weather(spot.weather)
    if (spot.trainAt) {
      const at = toWorld(spot.trainAt.lat, spot.trainAt.lon)
      hooks.trainTimeNear(at.x, at.z)
    }
    const animals = this.options.animals()
    if (spot.subject === 'dog' && animals) animals.setDogClock(animals.restClock(1))
    const look = pose.look
    const heading = Math.atan2(-look.x, -look.z)
    const pitch = Math.asin(Math.max(-1, Math.min(1, look.y)))
    if (spot.camera === 'ride') {
      // Board from the lake side, so the ride camera sits by the window
      // that faces the look direction.
      const p = pose.position
      hooks.teleport(p.x + look.x * 25, p.y + 6, p.z + look.z * 25, heading, 0)
      hooks.camera('ride')
      return
    }
    hooks.teleport(pose.position.x, pose.position.y, pose.position.z, heading, pitch)
  }

  debugHooks(): MissionsDebug {
    return {
      spots: () => SPOTS.map((s) => ({ id: s.id, subject: s.subject, time: s.time, weather: s.weather, camera: s.camera })),
      stage: (id) => this.stage(id),
      check: () => this.check(),
      shoot: () => this.request(null),
      earned: () => [...this.earned],
      timing: () => ({ ...lastCapture }),
      stored: async () => {
        // Queued behind any album work still running, such as the move of old photos at load.
        await this.album.file('')
        const photos = [...this.album.shots, ...this.album.cards.values()]
        const out = []
        for (const p of photos) {
          const file = await this.album.file(p.id)
          out.push({ id: p.id, starred: p.starred, full: p.full, bytes: file?.size ?? 0, type: file?.type ?? '' })
        }
        return out
      },
      reset: () => {
        dropLegacy(readLegacy(this.earned))
        this.earned.clear()
        try {
          localStorage.removeItem(PROGRESS_KEY)
        } catch {
        }
        this.publish()
        return this.album.clear()
      },
    }
  }

  dispose(): void {
    removeEventListener('keydown', this.keyDown)
    this.closePhoto()
  }
}
