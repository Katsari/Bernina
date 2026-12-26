// The Camerata Pontresina's salon waltz in the Taiswald, in D. `Il god chanta`
// is still to check with a speaker.
import { theme } from '../theme'

/**
 * The forest sings: a salon waltz heard through the trees. Violin with rubato,
 * felt piano on two and three, pizzicato bass on one; ABA, and the violin
 * slides up an octave to the top of the A section. The violin is written from
 * D5.
 */
export const GOD = theme({
  id: 'god',
  name: 'Il god chanta',
  gloss: 'the forest sings',
  key: 'D',
  meter: 3,
  tempo: 100,
  cells: {
    a: {
      lead: "mp (1:2 3 | 5:2 3 | 4:2 2 | 7,:3) | (2:2 4 | 6:2 4 | 3:2 2 | 1:3 | mf 1':2 7 | 6:2 5 | 4:2 3 | 2:3) ; | mp (3:2 2 | 4:2 6, | 2:2 7, | 1:3) ;",
      chords: 'I | I | V7 | V7 | V7 | ii | V | I | I | vi | IV | V | I | ii | V7 | I',
      cadence: true,
    },
    b: {
      lead: "p (6:2 7 | 1':2 6 | 5:2 4 | 3:3) ; | mp (4 3 2 | 3 2 1 | 2 1 7, | 5,:3) ;",
      chords: 'vi | vi | I/5 | vi | IV | I | V7 | V7',
    },
  },
})
