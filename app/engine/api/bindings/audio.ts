import { AudioSystem, type AudioDebug } from '../../systems/audio'
import type { TrainsSystem } from '../../systems/trains'
import type { BirdSystem } from '../../systems/bird'
import type { DriveSystem } from '../../systems/drive'
import type { BindingInputs, SystemBinding } from '../binding'
import { state } from '../state'

declare global {
  interface Window {
    __audio?: AudioDebug
  }
}

/** The sound follows the trains, so it is made from them; the volume and mute commands are the loop's and land in `state`. */
export function audioBinding(inputs: BindingInputs, trains: TrainsSystem, bird: BirdSystem, drive?: DriveSystem): SystemBinding<AudioSystem> {
  const audio = new AudioSystem({
    trains,
    score: inputs.options.score,
    eagle: () => bird.soundState(),
    drive: drive ? () => drive.soundSnapshotRead() : undefined,
  })
  window.__audio = audio.debugHooks()
  const game = audio.game
  function follow(): void {
    game.soundVolume = state.soundVolume
    game.soundMuted = state.soundMuted
    game.musicVolume = state.musicVolume
    game.musicOn = state.musicOn
    game.photoMode = state.photoMode
    game.paused = state.paused
    game.camera = state.camera
    game.rideCable = state.rideCable
    game.rideChainage = state.rideChainage
    game.underwater = state.underwater
    game.weather = state.weather
    game.season = state.season
    game.dayTime = state.dayTime
    game.clockHour = state.clockHour
    game.speed = state.speed
    game.altitude = state.altitude
    game.altitudeAboveGround = state.altitudeAboveGround
    game.journal = state.journal
  }
  follow()
  return {
    system: audio,
    writeState() {
      follow()
      state.audioLocked = audio.locked
    },
    dispose() {
      delete window.__audio
      state.audioLocked = false
    },
  }
}
