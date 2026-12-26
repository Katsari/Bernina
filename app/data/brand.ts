/**
 * The game's name and tagline. The page title, the meta description, the
 * menu and the loading screen all read them from here, so a rename is a
 * change to this file alone.
 */
export const BRAND = {
  name: 'Bernina',
  tagline: 'Fly from St. Moritz to Tirano.',
  description: 'Fly freely over the Bernina Express line, from St. Moritz to Tirano, on real terrain.',
  /** The train red, for the browser bar and the installed app's title bar. */
  themeColor: '#c8102e',
  /** The loading screen's paper, shown while an installed app starts. */
  backgroundColor: '#f7f3ec',
  /** The classic WebGL version, for phones and browsers without WebGPU. */
  classicUrl: 'https://bernina-pocket.katsari.workers.dev',
} as const
