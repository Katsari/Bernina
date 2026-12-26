import { WeatherSystem } from '../../systems/weather'
import { dayTimeOf } from '../../weather/daylight'

/** Seconds of blend a moved shot runs at once, so the weather and the snowline land as a fresh page starts them. */
const SHOT_SETTLE_S = 1e4
import type { Weather } from '../state'
import type { BindingInputs, SystemBinding } from '../binding'
import { state } from '../state'

export interface WeatherDebug {
  set(weather: Weather): void
  /** The time slider, 0 dawn to 1 night. */
  time(dayTime: number): void
  /** A lightning strike now; `hold` keeps the flash at its peak until called again with false. */
  strike(hold?: boolean): void
  /** True holds the sky free of volumetric clouds and their shadows. */
  cloudless(on: boolean): void
  state(): Record<string, number | string>
}

declare global {
  interface Window {
    __weather?: WeatherDebug
  }
}

export function weatherBinding(inputs: BindingInputs): SystemBinding<WeatherSystem> {
  const { options, start } = inputs
  const weather = new WeatherSystem({
    dayTime: dayTimeOf(options.time),
    weather: options.weather,
    living: options.living,
    season: start.season ?? 'summer',
    openingHaze: !options.shot,
  })
  state.windFx = options.windFx && start.windFx !== false
  weather.setWindFx(state.windFx)
  window.__weather = {
    set: (w) => weather.setWeather(w),
    time: (dayTime) => weather.setDial(dayTime),
    strike: (hold = false) => weather.strike(hold),
    cloudless: (on) => weather.setCloudless(on),
    state: () => weather.stats(),
  }
  return {
    system: weather,
    command(command) {
      switch (command.name) {
        case 'time':
          weather.setDial(command.value)
          return true
        case 'timeFlow':
          weather.setFlowing(command.on)
          return true
        case 'weather':
          weather.setWeather(command.weather)
          return true
        case 'weatherChange':
          weather.setChanging(command.on)
          return true
        case 'live':
          weather.setLive(command.on)
          return true
        case 'windFx':
          weather.setWindFx(command.on)
          state.windFx = command.on
          return true
        case 'season':
          // The foliage, trains and life follow the season too, so it is passed on.
          weather.setSeason(command.season)
          return false
        default:
          return false
      }
    },
    shot(next) {
      weather.setDial(dayTimeOf(next.time))
      weather.setWeather(next.weather)
      weather.living.update(SHOT_SETTLE_S)
    },
    writeState() {
      weather.setFlying(state.camera === 'fly' && state.intro === 'off' && !state.photoMode)
      const day = weather.readout()
      state.dayTime = day.dayTime
      state.time = day.time
      state.clockHour = day.clockHour
      state.timeFlowing = day.flowing
      state.weather = day.weather
      state.weatherChanging = day.changing
      state.liveOn = day.liveOn
      state.liveStatus = day.liveStatus
    },
    stats: () => weather.stats(),
    dispose() {
      delete window.__weather
    },
  }
}
