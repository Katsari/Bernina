// The Engadin, north of the pass, in D. Names are Romansh (Puter). `chanzun`,
// `lej`, `staila` and `plövgia` are checked words; the plurals `lejs` and `stailas`
// follow the regular pattern and are still to check with a speaker.
//
// The lead is written with degree 1 on D4, the answer with degree 1 on D3; the
// conductor gives each role its instrument and octave per piece.
import { theme } from '../theme'

/**
 * The valley song: the whole game's identity in 16 bars. The horn asks, the
 * clarinet answers an octave down; bar 10 leans 4 onto 3 over the tonic, doubled
 * a sixth below, the score's first sigh.
 */
export const CHANZUN = theme({
  id: 'chanzun',
  name: 'Chanzun da la val',
  gloss: 'song of the valley',
  key: 'D',
  meter: 3,
  tempo: 63,
  cells: {
    intro: { chords: 'I' },
    song: {
      lead: "mp (1 2 3 | 5:2 4^) | r:3 | r:3 | (1 2 3 | 5:2 6 | 1':2 7 | 5:3) ; | mf (6:2 5 | {4}3:3) | (5:2 3 | 2:3) ; | p (1 2 3 | 5:2 4^) | r:3 | pp 5:3",
      answer: "r:3 | r:3 | mp 3:3 | r (2 1) ; | r:3 | r:3 | p (4:2 3 | 2:3) ; | mp 1':3 | ({6}5:3) | 1':3 | 5:3 ; | r:3 | r:3 | p (3 2:2 | 1:3)",
      chords: 'I | IV/1 | I | V/1 | I | IV | ii7 | V | IV | I | vi | V | I | IV/1 | V7sus:1 V:2 | I',
      cadence: true,
    },
  },
})

/**
 * The lakes: still water and morning air, the song taken apart into four-bar
 * cells with space between them. `fa` holds the alphorn fa over IV above a
 * tonic pedal, so it glows; `b2` ends its B section with a descending sequence,
 * the clarinet leading and the horn under it.
 */
export const LEJS = theme({
  id: 'lejs',
  name: 'Lejs',
  gloss: 'the lakes',
  key: 'D',
  meter: 3,
  tempo: 60,
  cells: {
    intro: { chords: 'I | IV/1' },
    a: {
      lead: 'mp (1 2 3 | 5:2 4^) | r:3 | r:3',
      answer: 'r:3 | r:3 | mp 3:3 | r (2 1) ;',
      chords: 'I | IV/1 | I | V/1',
    },
    a2: {
      lead: "mp (1 2 3 | 5:2 6 | 1':2 7 | 5:3) ;",
      answer: 'r:3 | r:3 | p (4:2 3 | 2:3) ;',
      chords: 'I | IV | ii7 | V',
    },
    b: {
      lead: 'mf (6:2 5 | {4}3:3) | (5:2 3 | 2:3) ;',
      answer: "mp 1':3 | ({6}5:3) | 1':3 | 5:3 ;",
      chords: 'IV | I | vi | V',
    },
    b2: {
      tune: 'answer',
      lead: 'p 1:3~ | 1:3 | 6,:3 | 7,:3',
      answer: "mf (6':2 5' | 5':2 4' | 4':2 3' | 2':3) ;",
      chords: 'IV | I/3 | ii | V',
    },
    fa: {
      lead: 'p (1 2 3 | 5:2 4^~ | 4^:3 | 3:3) ;',
      answer: 'r:3 | r:3 | pp 6:3 | 5:3 ;',
      chords: 'I | IV/1 | IV/1 | I',
    },
    coda: {
      lead: 'p (1 2 3 | 5:2 4^) | r:3 | pp 5:3',
      answer: 'r:3 | r:3 | p (3 2:2 | 1:3)',
      chords: 'I | IV/1 | V7sus:1 V:2 | I',
      cadence: true,
    },
    coda2: {
      lead: 'p (5:2 3 | 2 1 2 | 3:2 2 | 1:3)',
      answer: 'r:3 | pp (5:3 | 4:3 | 3:3)',
      chords: 'I | V/1 | V7 | I',
      cadence: true,
    },
  },
})

/**
 * Stars: the motif in long values on the harp, the celesta answering high, the
 * cello holding its open D very softly. `star` is a long rest and then a single
 * high celesta note. The harp cannot play the fa, so the night never asks it.
 */
export const STAILAS = theme({
  id: 'stailas',
  name: 'Stailas',
  gloss: 'stars',
  key: 'D',
  meter: 3,
  tempo: 48,
  cells: {
    intro: { drone: 'pp 1:6', chords: 'I | I' },
    rise: {
      lead: 'p 1:3 | 2:3 | 3:3 | 5:3',
      answer: 'r:3 | r:3 | r:3 | r 5 3',
      drone: 'pp 1:6 | 1:6',
      chords: 'I | IV/1 | I | I',
    },
    fall: {
      lead: 'p 5:3 | 4:3 | 3:3 | 2:3 ;',
      drone: 'pp 1:6 | 5:6',
      chords: 'I | IV | vi | V/1',
    },
    star: {
      answer: "r:3 | r:3 | r:3 | mp 5':3",
      drone: 'pp 1:12',
      chords: 'I | I | I | I',
    },
    coda: {
      lead: 'p 3:3 | 2:3 | 1:3',
      answer: "r:3 | r:3 | pp 1':3",
      drone: 'pp 1:9',
      chords: 'IV/1 | V/1 | I',
      cadence: true,
    },
  },
})

/**
 * Accompaniment, one bar each. The harp's drops in the Lejs fall high, like
 * light on the water; its bass note sounds when the chord changes. Viafier is
 * the train as the band's drummer: pizzicato bass on one, guitar and harp
 * chords on two and three.
 */
export const PATTERNS = {
  drops: ["0:B,, 1.5:5' 2.5:3'", "0:B,, 2:8'", "0:B,, 1:10 2:5'", "1.5:12 2.5:8'"],
  song: ["0:B,, 1:8 1.5:5' 2.5:3'", "0:B,, 1:10 2:12", "0:B,, 1:8 2:5'"],
  rain: ["0:B,, 2:5'", '1.5:10', "0:B,, 1.5:3'"],
  viafier: { bass: '0:B~0.8!', chords: '1:C~0.4 2:C~0.4', harp: "1:5'~0.5 2:3'~0.5" },
} as const
