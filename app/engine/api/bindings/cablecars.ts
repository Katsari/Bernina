import { Vector3 } from 'three/webgpu'
import { standInCableModels } from '../../cablecars/stand-in-models'
import { CableCarsSystem } from '../../systems/cablecars'
import type { BindingInputs, SystemBinding } from '../binding'
import { MAP_CABINS, mapLive } from '../state'

/** Shipped in every build, since the browser tests run on the built site. */
export interface CableCarsDebug {
  /** Where each cabin's carriage runs, world metres, and its line's direction toward the top. */
  cabins(): { x: number; y: number; z: number; dirX: number; dirZ: number }[]
  time(): number
  /** Sets the line clock and places every cabin there at once. */
  setTime(seconds: number): void
  /** Holds the clock where it is, or lets it run. */
  hold(on: boolean): void
}

declare global {
  interface Window {
    __cablecars?: CableCarsDebug
  }
}

export function cableCarsBinding(inputs: BindingInputs): SystemBinding<CableCarsSystem> {
  const cables = new CableCarsSystem({ models: standInCableModels, hold: inputs.options.cableAt })
  const point = new Vector3()
  window.__cablecars = {
    cabins: () => {
      const fleet = cables.fleet
      if (!fleet) return []
      return Array.from({ length: fleet.cabinCount }, (_, i) => {
        fleet.cabinPoint(i, point)
        const plan = fleet.cabinPlan(i)
        return { x: point.x, y: point.y, z: point.z, dirX: plan.dirX, dirZ: plan.dirZ }
      })
    },
    time: () => cables.fleet?.time ?? 0,
    setTime: (seconds) => {
      if (cables.fleet) cables.fleet.time = seconds
    },
    hold: (on) => {
      const fleet = cables.fleet
      if (fleet) fleet.hold = on ? fleet.time : null
    },
  }
  return {
    system: cables,
    writeState() {
      const fleet = cables.fleet
      if (!fleet) return
      const n = Math.min(fleet.cabinCount, MAP_CABINS)
      for (let i = 0; i < n; i++) {
        fleet.cabinPoint(i, point)
        mapLive.cabins[i * 2] = point.x
        mapLive.cabins[i * 2 + 1] = point.z
      }
      mapLive.cabinCount = n
    },
    shot(next) {
      const fleet = cables.fleet
      if (!fleet) return
      fleet.hold = next.cableAt
      if (next.cableAt !== null) fleet.time = next.cableAt
    },
    stats: () => cables.stats(),
    dispose() {
      delete window.__cablecars
      mapLive.cabinCount = 0
    },
  }
}
