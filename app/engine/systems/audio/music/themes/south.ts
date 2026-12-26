// South of the pass, in G. Names are Italian. The lead is written with degree 1
// on G4, the answer on G3. Each piece has a `bridge` cell, Lo spartiacque, played
// before it when the D music was heard in the last minutes: D becomes D7, the C
// natural sounds for the first time, and G arrives.
import { theme, type CellSpec } from '../theme'

const BRIDGE: CellSpec = { lead: 'p (5:3 | 4:2 3 | 1:3) ;', chords: 'V | V7 | I' }

/**
 * The descent from Alp Grüm: the motif turned downward, flowing in 6/8 like the
 * line's loops, in quavers. The clarinet takes the tune as it warms, and lowest
 * down the cello sings the answer part as a counter-melody. The B half ends in
 * a descending sequence.
 */
export const DISCESA = theme({
  id: 'discesa',
  name: 'La discesa',
  gloss: 'the descent',
  key: 'G',
  meter: 6,
  tempo: 138,
  cells: {
    bridge: { lead: 'p (5:6 | 4:3 3:3 | 1:6) ;', chords: 'V:6 | V7:6 | I:6' },
    intro: { chords: 'I:3 V:3' },
    a: {
      lead: "mp (5 4 3 1:3 | 2 3 5 1':3) | (6 5 4 3:3 | 2:3 5,:3) ; | (5 4 3 1:3 | 4 5 6 {2'}1':3) | (6 5 4 3 2 1 | 1:6) ;",
      answer: 'mp 3:6 | 2:3 3:3 | 6,:3 5,:3 | 4:3 7,:3 | 3:6 | 1:3 3:3 | 1:3 7,:3 | 1:6',
      chords: 'I:3 I:3 | V:3 I:3 | IV:3 I:3 | ii:3 V:3 | I:3 I:3 | IV:3 I:3 | IV:3 V7:3 | I:6',
    },
    b: {
      lead: "mf (3 2 1 5,:3 | 6, 7, 1 2:3 | 3 4 5 {6}5:3 | 4 3 2 5,:3) ; | (6 5 4 5:3 | 5 4 3 4:3 | 4 3 2 3:3 | 2:3 1:3)",
      answer: 'mp 3:3 7,:3 | 1:3 7,:3 | 3:6 | 4:3 7,:3 | 1:3 7,:3 | 4:3 1:3 | 1:3 3:3 | 7,:3 1:3',
      chords: 'I:3 V:3 | vi:3 V:3 | I:3 I:3 | IV:3 V:3 | IV:3 V:3 | V7:3 IV:3 | IV:3 I:3 | V:3 I:3',
      cadence: true,
    },
  },
})

/**
 * The Ländler of the Borgo: two clarinets, the second a third below, the
 * örgeli's short dry chords and the bass on one. AABA, and a trio in C where
 * the clarinets drop to their warm low register. The B section ends in a
 * descending sequence on the dominant.
 */
export const LANDLER = theme({
  id: 'landler',
  name: 'Il Ländler del Borgo',
  gloss: 'the Ländler of the Borgo',
  key: 'G',
  meter: 3,
  tempo: 112,
  cells: {
    bridge: BRIDGE,
    intro: { chords: 'I' },
    a: {
      lead: 'mf 1 2 3 | 5:2 4 | 3 2 1 | 2:3 ; | 1 2 3 | 5:2 6 | 5 4 2 | 1:3 ;',
      chords: 'I | I | V7 | V7 | I | IV | V7 | I',
      cadence: true,
    },
    b: {
      lead: 'p 3 4 5 | 6:2 4 | 5 4 3 | 2:3 ; | mf 6 5 4 | 5 4 3 | 4 3 2 | 5,:3 ;',
      chords: 'I | IV | I | V | IV | I | V7 | V7',
    },
    trio: {
      lead: 'mp (4, 5, 6, | 1:2 b7, | 6, 5, 4, | 5,:3) ; | (4, 5, 6, | 1:2 2 | 1 b7, 5, | 4,:3) ;',
      chords: 'IV | IV | I7 | I7 | IV | bVII | I7 | IV',
    },
  },
})

/**
 * The waltz of the Madonna: an Italian café waltz, sweet and a little sad. The
 * fisarmonica sings with wide musette tuning, the cello answers, the mandolin
 * trembles a third under the tune. The B section turns to E minor and passes
 * through A minor before the return; the church bell rings on the last cadence.
 */
export const VALZER = theme({
  id: 'valzer',
  name: 'Valzer della Madonna',
  gloss: 'waltz of the Madonna',
  key: 'G',
  meter: 3,
  tempo: 96,
  cells: {
    bridge: BRIDGE,
    intro: { chords: 'I' },
    a: {
      lead: "mp (5:2 3 | 4:2 2 | 3:2 1 | 2:3) | (5:2 3 | 6:2 5 | 4 3 2 | 1:3) ; | mf (6:2 1' | {2'}1':2 6 | 5:2 3 | 2:3) | (5:2 4 | 3:2 2 | 2 3 2 | 1:3) ;",
      answer: 'p 3:3 | 4:3 | 3:3 | 4:3 | 3:3 | 4:3 | 4:2 7,:1 | 1:3 | 4:3 | 3:3 | 3:3 | #4:3 | 4:3 | 3:3 | 4:3 | 3:3',
      chords: 'I | V7 | I | V7 | I | IV | V7 | I | IV | I/5 | vi | II7 | V7 | I | V7 | I',
      cadence: true,
    },
    b: {
      lead: 'p (3:2 6, | 7,:2 #5, | 6,:2 7, | 1:3) ; | (2:2 1 | 7,:2 6, | #5,:2 7, | 6,:3) ; | mp (3:2 2 | 4:2 3 | 2:2 1 | 7,:3) ; | mf (6:2 5 | 5:2 4 | 4:2 3 | 2:3)',
      answer: 'p 6,:3 | 7,:3 | 6,:3 | 1:3 | 1:3 | 7,:3 | 7,:3 | 6,:3 | 6,:3 | 1:3 | 1:3 | 7,:3 | 6,:3 | 1:3 | 7,:3 | 7,:3',
      chords: 'vi | III7 | vi | IV | ii | III7 | III7 | vi | vi | IV | ii | III7 | vi | ii | V7 | V7',
    },
  },
})

/**
 * The round dance at the Brusio spiral: the Ländler's head in canon one bar
 * apart, each turn a step higher and faster, then 5 4 3 2 1 with a ritard as
 * the train leaves the spiral.
 */
export const GIROTONDO = theme({
  id: 'girotondo',
  name: 'Girotondo',
  gloss: 'ring-a-ring, a round dance',
  key: 'G',
  meter: 3,
  tempo: 120,
  cells: {
    one: { lead: 'mf 1 2 3 | 5:2 4 | 3 2 1 | 2:3', answer: 'r:3 | mp 1 2 3 | 5:2 4 | 3 2 1', chords: 'I | I | I | V7', tempo: 120 },
    two: { lead: 'mf 2 3 4 | 6:2 5 | 4 3 2 | 3:3', answer: 'r:3 | mp 2 3 4 | 6:2 5 | 4 3 2', chords: 'ii | ii | ii | V7', tempo: 132 },
    three: { lead: 'f 3 4 5 | 7:2 6 | 5 4 3 | 4:3', answer: 'r:3 | mf 3 4 5 | 7:2 6 | 5 4 3', chords: 'iii | iii | vi | V7', tempo: 144 },
    coda: { lead: 'mf 5 4 3 | 2:3 | 1:3', answer: 'mp 3 2 1 | 7,:3 | 1:3', chords: 'I | V7 | I', tempo: 132, cadence: true },
  },
})

/**
 * The Poschiavo town band's Sunday chorale: four-part hymn harmony with a real
 * bass line, the tuba doubling it an octave down. Cornet from G4, flugelhorn
 * from G4, tenor horn from G3, euphonium from G2.
 */
export const CORALE = theme({
  id: 'corale',
  name: 'Corale della domenica',
  gloss: 'Sunday chorale',
  key: 'G',
  meter: 4,
  tempo: 60,
  cells: {
    verse: {
      lead: 'mp (3:2 4:2 | 3:2 2:2) ; | (3:2 4:2 | 2:2 1:2) ;',
      alto: 'mp (1:2 1:2 | 1:2 7,:2) ; | (1:2 6,:2 | 7,:2 5,:2) ;',
      tenor: 'mp (5:2 6:2 | 5:2 5:2) ; | (6:2 4:2 | 4:2 3:2) ;',
      bass: 'mp (1:2 4:2 | 3:2 5:2) ; | (6:2 4:2 | 5:2 1:2) ;',
      chords: 'I:2 IV:2 | I/3:2 V:2 | vi:2 IV:2 | V7:2 I:2',
      cadence: true,
    },
  },
})
