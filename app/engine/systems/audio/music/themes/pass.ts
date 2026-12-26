// The Bernina Pass and its one-time cue, in D. `vadret` (glacier) is a checked
// Romansh word. Vadret has no thirds in its harmony, only the bare fifth, so
// nothing sounds major or minor; the alphorn alone carries the melody.
import { theme } from '../theme'

/**
 * Glacier: almost nothing. A low D, glass partials entering one by one, the
 * alphorn alone. The moment is `fa`: the fa held for ten beats over the bare
 * fifth, then silence. The alphorn is written from D4, the glass from D6.
 */
export const VADRET = theme({
  id: 'vadret',
  name: 'Vadret',
  gloss: 'glacier',
  key: 'D',
  meter: 4,
  tempo: 43,
  cells: {
    intro: { answer: 'pp 5:4', drone: 'pp 1:4', chords: 'I5' },
    rise: { lead: 'mp (1:4 | 2:4 | 3:8)', answer: 'r:4 | r:4 | pp 1:8', drone: 'pp 1:16', chords: 'I5 | I5 | I5 | I5' },
    fa: { lead: 'p (5:6 4^:10) ;', answer: 'r:8 | pp 5:8', drone: 'pp 1:16', chords: 'I5 | I5 | I5 | I5' },
    top: { lead: "mp (1':4 5:8) ;", answer: 'r:4 | pp 1:8', drone: 'pp 1:12', chords: 'I5 | I5 | I5' },
    coda: { lead: 'p (5:4 | 1:8)', answer: 'r:8 | pp 5:4', drone: 'pp 1:12', chords: 'I5 | I5 | I5', cadence: true },
  },
})

/**
 * The door to the south, once, where the Palü glacier opens up. A D pedal and
 * glass; the alphorn plays the whole motif and holds the fa while the strings
 * move from D to D7. The ear expects the fa to fall to F sharp; instead the
 * harmony turns to G and the fa settles on G, the new tonic: the score's one
 * surprise and its key change. Then the song's head in G, everyone playing, and
 * the last chord held while the bell rings. Written in D: G is 4.
 */
export const PORTA = theme({
  id: 'porta',
  name: 'La porta del Sud',
  gloss: 'the door to the south',
  key: 'D',
  meter: 3,
  tempo: 56,
  cells: {
    door: {
      lead: "r:3 | r:3 | mp (1 2 3 | 5:2 4^~ | 4^:3~ | 4^:2 4:1~ | 4:3) ; | r:3 | mf (4 5 6 | 1':2 b7 | 6:3) | r (5 4) ; | f (4 5 6 | 1':2 6 | 1':3~ | 1':3)",
      answer: "r:3 | r:3 | r:3 | r:3 | r:3 | r:3 | r:3 | r:3 | mp 6,:3 | b7,:3 | 6,:3 | 5,:3 | mf 6,:3 | 1:3 | 6,:6",
      drone: 'pp 1:3 | 5:3 | r:3 | r:3 | r:3 | r:3 | p 4:6 | r:3 | r:3 | r:3 | r:3 | r:3 | r:3 | r:6',
      chords: 'I5 | I5 | I | I | I7 | I7:2 IV:1 | IV | IV | IV | bVII | IV | I | IV | I | IV | IV',
      cadence: true,
    },
  },
})
