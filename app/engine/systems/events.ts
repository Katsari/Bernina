/**
 * Typed events between systems. A handler runs in the same frame, after the
 * sender's `update` or `tick`; `on` returns the unsubscribe the subscriber
 * calls in its own `dispose`.
 */
import type { Weather } from '../api/state'

export interface EngineEventMap {
  /** The drawn ground between two world corners changed height, metres. */
  groundChanged: { x0: number; z0: number; x1: number; z1: number }
  /** A heightmap tile's final heights are drawn and answer `SystemContext.heightAt`. */
  tileArrived: { r: number; c: number }
  /** What `SystemContext.covered` or `floorAt` reports changed between two world corners, metres: houses or streets arrived or moved. */
  coverChanged: { x0: number; z0: number; x1: number; z1: number }
  /** The dog barked at the flyer: metres away, and -1 left to 1 right of the view. */
  dogBarked: { distance: number; pan: number }
  /**
   * The cow herds are placed, once. Four cows a herd carry a bell; `live`
   * holds their x, y, z in world metres, rewritten in place while the herd
   * is drawn.
   */
  cowHerdsPlaced: { herds: readonly { x: number; y: number; z: number; cows: readonly { dx: number; dz: number; pitch: number; ring: number; phase: number }[]; live: Float32Array }[] }
  /** A lightning strike: metres from the camera, so thunder can follow at 343 m/s. */
  lightningStruck: { distance: number }
  /** The weather shown changed, after a transition passes its middle. */
  weatherChanged: { weather: Weather }
  /** The eye went under a lake's or river's surface (`under` true) or came out. */
  underwaterChanged: { under: boolean }
  /** The shutter was pressed; the photo is taken from the next drawn frame. */
  shutterPressed: Record<string, never>
  /** The player started (`on`) or stopped flying the golden eagle; the cameras hand the view to it. */
  eagleFlying: { on: boolean }
  /** The flown eagle is near a race's start perch, now and then while it stays near: metres away, and -1 left to 1 right of the view. */
  startPerchNear: { distance: number; pan: number }
  /** The flown eagle went through a race's finish gate: -1 left to 1 right of the view. */
  raceFinished: { pan: number }
  /** The racing eagle's tailwind started: where the eagle is, world metres, and its velocity, m/s. */
  eagleTailwind: { x: number; y: number; z: number; vx: number; vy: number; vz: number }
}

export type EngineEventName = keyof EngineEventMap
type Handler<K extends EngineEventName> = (event: EngineEventMap[K]) => void

export class EngineEvents {
  private readonly handlers: { [K in EngineEventName]?: Handler<K>[] } = {}

  on<K extends EngineEventName>(name: K, handler: Handler<K>): () => void {
    const list = (this.handlers[name] ??= []) as Handler<K>[]
    list.push(handler)
    return () => {
      const at = list.indexOf(handler)
      if (at >= 0) list.splice(at, 1)
    }
  }

  emit<K extends EngineEventName>(name: K, event: EngineEventMap[K]): void {
    const list = this.handlers[name] as Handler<K>[] | undefined
    if (list) for (const handler of list) handler(event)
  }

  clear(): void {
    for (const name of Object.keys(this.handlers) as EngineEventName[]) delete this.handlers[name]
  }
}
