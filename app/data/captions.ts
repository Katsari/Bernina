// No Vue or DOM, so `npm run test:captions` runs the rules in Node.
import type { KeyValueStore } from './tips'

export interface Caption {
  id: string
  title: string
  text: string
  /** Metres of chainage from St. Moritz along the line in `track.bin`. */
  at: number
  sources: readonly string[]
}

export const CAPTION_SHOW_S = 8
/** Metres before the landmark: about 15 s ahead at line speed. */
export const CAPTION_LEAD = 150
/** Metres; a larger move between two 5 Hz readings is a jump, not a run, since a train runs at most 10 m/s. */
export const CAPTION_JUMP = 400

export const CAPTIONS: readonly Caption[] = [
  {
    id: 'st-moritz',
    title: 'St. Moritz',
    text: 'The Bernina line starts here, at 1,775 m. With the Albula line it has been a UNESCO World Heritage Site since 2008.',
    // Past the buffer stop, so a train leaving and a train arriving both pass it.
    at: 300,
    sources: ['https://en.wikipedia.org/wiki/St._Moritz_railway_station', 'https://www.rhb.ch/en/unesco-world-heritage-rhb/'],
  },
  {
    id: 'punt-muragl',
    title: 'Punt Muragl',
    text: 'Beside this halt a funicular climbs to the summit of Muottas Muragl.',
    at: 3605,
    sources: ['https://en.wikipedia.org/wiki/Punt_Muragl_Staz_railway_station'],
  },
  {
    id: 'pontresina',
    title: 'Pontresina',
    text: 'Two power systems meet here: 11 kV AC from Samedan and 1,000 V DC on the Bernina line. One track has a switchable wire for trains that run on both.',
    at: 5865,
    sources: ['https://en.wikipedia.org/wiki/Pontresina_railway_station'],
  },
  {
    id: 'morteratsch',
    title: 'Morteratsch Glacier',
    text: 'Morteratsch station once stood at the ice front. By 2016 the ice had retreated more than 2.8 km.',
    at: 12188,
    sources: ['https://en.wikipedia.org/wiki/Morteratsch_Glacier'],
  },
  {
    id: 'bernina-diavolezza',
    title: 'Bernina Diavolezza',
    text: 'A cable car beside the station climbs to 2,978 m. From the top you see Piz Bernina, the only 4,000 m peak in the Eastern Alps.',
    at: 16843,
    sources: ['https://www.myswitzerland.com/en-us/experiences/diavolezza-1/', 'https://en.wikipedia.org/wiki/Bernina_Diavolezza_railway_station'],
  },
  {
    id: 'lej-nair',
    title: 'Lej Nair',
    text: 'This lake drains north, by the Inn and the Danube, to the Black Sea.',
    at: 21000,
    sources: ['https://en.wikipedia.org/wiki/Lago_Bianco'],
  },
  {
    id: 'lago-bianco',
    title: 'Lago Bianco',
    text: 'Two dams, built from 1910 to 1911, joined two smaller lakes into this reservoir. Its water flows south, by the Poschiavino, the Adda and the Po, to the Mediterranean.',
    at: 21800,
    sources: ['https://en.wikipedia.org/wiki/Lago_Bianco'],
  },
  {
    id: 'ospizio-bernina',
    title: 'Ospizio Bernina, 2,253 m',
    text: 'The highest point and the highest station of the Bernina line.',
    at: 22697,
    sources: ['https://en.wikipedia.org/wiki/Ospizio_Bernina_railway_station', 'https://www.treninorosso.it/en/the-bernina-railway-and-bernina-express'],
  },
  {
    id: 'alp-grum',
    title: 'Alp Grüm, 2,091 m',
    text: 'Cavaglia lies 400 m lower and 1.5 km away in a straight line, but 6 km away by rail.',
    at: 27242,
    sources: ['https://en.wikipedia.org/wiki/Alp_Gr%C3%BCm_railway_station'],
  },
  {
    id: 'grades',
    title: 'Grades up to 7 %',
    text: 'The line climbs the Bernina Pass on grades of up to 7 %, with no rack and pinion.',
    at: 29500,
    sources: ['https://en.wikipedia.org/wiki/Bernina_railway', 'https://www.myswitzerland.com/en-us/experiences/rhaetian-railway-albulabernina/'],
  },
  {
    id: 'cavaglia',
    title: 'Cavaglia',
    text: 'After the ice age, meltwater from the retreating Bernina glacier carved potholes up to 15 m deep into the rock here.',
    at: 33230,
    sources: ['https://en.wikipedia.org/wiki/Cavaglia', 'https://www.trenodelbernina.it/scopri-le-marmitte-dei-giganti-di-cavaglia/'],
  },
  {
    id: 'poschiavo',
    title: 'Poschiavo',
    text: 'An Italian-speaking town. Its palazzi were built by local people who made their fortune abroad, many of them in Spain.',
    at: 43759,
    sources: ['https://en.wikipedia.org/wiki/Poschiavo'],
  },
  {
    id: 'lago-di-poschiavo',
    title: 'Lago di Poschiavo',
    text: 'The line follows the shore from Le Prese to Miralago. The lake is 2.5 km long and up to 85 m deep.',
    at: 49000,
    sources: ['https://en.wikipedia.org/wiki/Lago_di_Poschiavo'],
  },
  {
    id: 'brusio',
    title: 'Brusio circular viaduct',
    text: 'Nine spans of 10 m carry the track round a spiral of 70 m radius, on a 7 % grade. It opened in 1908.',
    // The middle of the viaduct's span in `track.bin`.
    at: 54850,
    sources: ['https://en.wikipedia.org/wiki/Brusio_spiral_viaduct', 'https://www.rhb.ch/en/unesco-world-heritage-rhb/'],
  },
  {
    id: 'campocologno',
    title: 'Campocologno',
    text: 'The border station, built unusually large for customs. Beyond it the line enters Italy.',
    at: 57800,
    sources: ['https://en.wikipedia.org/wiki/Bernina_railway', 'https://en.wikipedia.org/wiki/Campocologno_railway_station'],
  },
  {
    id: 'tirano',
    title: 'Tirano, 429 m',
    text: 'The end of the line, in Italy. The train runs through the town centre beside the Basilica of the Madonna di Tirano.',
    // Short of the buffer stop, so a train arriving and a train leaving both pass it.
    at: 60400,
    sources: ['https://en.wikipedia.org/wiki/Tirano_railway_station_(RhB)', 'https://www.treninorosso.it/en/the-bernina-railway-and-bernina-express'],
  },
]

export class CaptionTracker {
  private last = NaN

  /** @param chainage The ridden train's middle, in metres; NaN when not riding. When a step crosses two captions, the further one wins. */
  update(chainage: number): Caption | null {
    const last = this.last
    this.last = chainage
    if (!Number.isFinite(chainage) || !Number.isFinite(last) || chainage === last) return null
    if (Math.abs(chainage - last) > CAPTION_JUMP) return null
    const down = chainage > last
    let found: Caption | null = null
    for (const caption of CAPTIONS) {
      const trigger = down ? caption.at - CAPTION_LEAD : caption.at + CAPTION_LEAD
      const crossed = down ? last < trigger && chainage >= trigger : last > trigger && chainage <= trigger
      if (crossed && (found === null || (down ? caption.at > found.at : caption.at < found.at))) found = caption
    }
    return found
  }

  reset(): void {
    this.last = NaN
  }
}

const CAPTIONS_OFF_KEY = 'bernina.captions.off'

function defaultStore(): KeyValueStore | null {
  try {
    return (globalThis as { localStorage?: KeyValueStore }).localStorage ?? null
  } catch {
    // Reading `localStorage` itself throws when site data is blocked.
    return null
  }
}

export function readCaptionsOn(store: KeyValueStore | null = defaultStore()): boolean {
  try {
    return store?.getItem(CAPTIONS_OFF_KEY) !== '1'
  } catch {
    return true
  }
}

export function writeCaptionsOn(on: boolean, store: KeyValueStore | null = defaultStore()): void {
  try {
    store?.setItem(CAPTIONS_OFF_KEY, on ? '0' : '1')
  } catch {
    // Full or blocked storage: the choice lasts for this visit only.
  }
}
