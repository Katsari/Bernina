// Temporale, the thunderstorm: only the low string pad, swelling and falling in
// the region's key, about 13 s a swell.
import { theme } from '../theme'

export const TEMPORALE = theme({
  id: 'temporale',
  name: 'Temporale',
  gloss: 'thunderstorm',
  key: 'D',
  meter: 3,
  tempo: 28,
  cells: {
    swell: { chords: 'vi | IV', cadence: false },
    home: { chords: 'I | I', cadence: true },
  },
})
