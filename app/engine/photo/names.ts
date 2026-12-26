import { BRAND } from '../../data/brand'

/** In the player's own time zone. */
export function localDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** An empty place becomes the game's name; characters no file system takes are dropped. */
export function photoFileName(place: string, date: string, extension: 'png' | 'jpg'): string {
  const parts = [BRAND.name, place || BRAND.name, date].filter(Boolean)
  return `${parts.join(' - ')}.${extension}`.replace(/[\\/:*?"<>|]+/g, '')
}
