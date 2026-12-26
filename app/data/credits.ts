/** Must agree with `ASSETS.md`. CC-BY and ODbL require attribution wherever the work is used. */
export interface Credit {
  what: string
  /** The person or organisation to credit, exactly as their page spells it. */
  author: string
  licence: string
  url: string
  /** True when the licence makes this credit compulsory. */
  required: boolean
  /** Wording the licence prescribes, shown in full and never paraphrased. */
  notice?: string
}

export const credits: Credit[] = [
  {
    what: 'Ibex model, from "Goat"',
    author: 'Poly by Google',
    licence: 'CC-BY 3.0',
    url: 'https://poly.pizza/m/d7dImmjtF8E',
    required: true,
  },
  {
    what: 'Bernese mountain dog, from "Dog"',
    author: 'Poly by Google',
    licence: 'CC-BY 3.0',
    url: 'https://poly.pizza/m/3fn1S0FAyCI',
    required: true,
  },
  {
    what: 'Perched golden eagle, from "Golden eagle"',
    author: 'Poly by Google',
    licence: 'CC-BY 3.0',
    url: 'https://poly.pizza/m/2YF1DGWp4vx',
    required: true,
  },
  {
    what: 'Cows, from "Cow" (two models)',
    author: 'Quaternius',
    licence: 'CC0 1.0',
    url: 'https://poly.pizza/m/26zM1outCr',
    required: false,
  },
  {
    what: '2022 Toyota GR86 - EU (Drive mode car)',
    author: 'Ddiaz Design',
    licence: 'CC BY-NC-SA 4.0',
    url: 'https://sketchfab.com/3d-models/2022-toyota-gr86-eu-2724aadbf88b4706a26cf7d1b2332d0c',
    required: true,
  },
  {
    what: 'Elevation, Copernicus DEM GLO-30',
    author: 'Copernicus, European Union and ESA',
    licence: 'COP-DEM-GLO-30-F licence',
    // Article 6(b) and 6(c) of the licence for COP-DEM-GLO-30-F: the notice
    // for adapted data (the heights are resampled and the railway is cut in)
    // and the liability sentence, both word for word.
    notice:
      'produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 ' +
      'provided under COPERNICUS by the European Union and ESA; all rights reserved. ' +
      'The organisations in charge of the Copernicus programme by law or by delegation do not incur any liability ' +
      'for any use of the Copernicus WorldDEM-30.',
    url: 'https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM',
    required: true,
  },
  {
    what: 'Detailed relief near the line, swissALTI3D, the beds of the Silsersee, Silvaplanersee and Lej da Champfèr, swissBATHY3D, and the heights of the Swiss buildings, swissBUILDINGS3D',
    author: 'Federal Office of Topography swisstopo',
    licence: 'swisstopo terms of use for free geodata (OGD)',
    // The terms make a source reference compulsory and give this as one of
    // the accepted forms.
    notice: 'Source: Federal Office of Topography swisstopo',
    url: 'https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices',
    required: true,
  },
  {
    what: 'Track, stations, water, forests and buildings',
    author: 'OpenStreetMap contributors',
    licence: 'ODbL 1.0',
    url: 'https://www.openstreetmap.org/copyright',
    required: true,
  },
]
