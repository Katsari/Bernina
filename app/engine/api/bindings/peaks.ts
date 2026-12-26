import { PeaksSystem } from '../../systems/peaks'
import type { BindingInputs, SystemBinding } from '../binding'
import { state } from '../state'

/** Pinned shots leave the boards out unless the URL asks with `?peaks=1`. */
export function peaksBinding(inputs: BindingInputs): SystemBinding<PeaksSystem> {
  const { options, start } = inputs
  const peaks = new PeaksSystem({ on: options.shot ? options.peaks : start.peakLabels !== false, fetchBytes: inputs.fetchBytes })
  return {
    system: peaks,
    command(command) {
      if (command.name !== 'peakLabels') return false
      peaks.setEnabled(command.on)
      return true
    },
    writeState() {
      peaks.hidden = state.paused || state.photoMode || state.intro !== 'off' || state.underwater
    },
    stats: () => ({ peakBoards: peaks.shown }),
  }
}
