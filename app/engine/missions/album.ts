// Starred shots and postcard photos are never removed by the cap or by a full
// disk, only by hand. Every change runs through one queue, so two quick shots
// never interleave their writes.
import { isQuotaError, type PhotoMeta, type PhotoStore } from './store'

export const ALBUM_MAX = 30
export const STAR_MAX = 10

export interface NewPhoto {
  place: string
  date: string
  time: number
  thumb: string
}

export interface LegacyPhotos {
  /** Newest first; `thumb` is a 640 by 360 JPEG data URL. */
  album: { thumb: string; place: string; date: string }[]
  cards: Map<string, string>
}

export const NOTE_FREED = 'Storage was full, so the oldest unstarred photos were removed.'
export const NOTE_SMALL = 'Storage is full: this photo is kept small in the journal. Download it now for the full size.'
export const NOTE_LOST = 'Storage is full: this photo could not be kept in the journal. Download it now.'

/** Oldest unstarred first; `keep` is never removed. */
export function overflow(album: readonly PhotoMeta[], max: number, keep = ''): string[] {
  const out: string[] = []
  let count = album.length
  for (let k = album.length - 1; k >= 0 && count > max; k--) {
    const photo = album[k]!
    if (photo.starred || photo.id === keep) continue
    out.push(photo.id)
    count--
  }
  return out
}

function newestFirst(a: PhotoMeta, b: PhotoMeta): number {
  return b.time - a.time
}

export class Album {
  /** Newest first. */
  shots: PhotoMeta[] = []
  readonly cards = new Map<string, PhotoMeta>()
  private queue: Promise<unknown> = Promise.resolve()
  private serial = 0

  constructor(
    private readonly store: PhotoStore | Promise<PhotoStore>,
    private readonly changed: () => void,
  ) {}

  private run<T>(task: (store: PhotoStore) => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => task(await this.store))
    this.queue = next.catch(() => {})
    return next
  }

  get starred(): number {
    return this.shots.reduce((n, p) => n + (p.starred ? 1 : 0), 0)
  }

  /** Resolves true when the legacy photos are safe in a persistent store and may be deleted. */
  load(legacy: LegacyPhotos): Promise<boolean> {
    return this.run(async (store) => {
      const all = await store.all().catch((): PhotoMeta[] => [])
      this.shots = all.filter((p) => p.kind === 'album').sort(newestFirst)
      for (const p of all) if (p.kind === 'card') this.cards.set(p.id.slice(5), p)
      let safe = true
      // Before the store the album held twelve at most, so it fits the cap.
      // Their times stay below any real one, keeping them oldest, in order.
      const moved: PhotoMeta[] = legacy.album.map((p, k) => ({
        id: `album:legacy-${k}`,
        kind: 'album',
        place: p.place,
        date: p.date,
        time: legacy.album.length - k,
        starred: false,
        thumb: p.thumb,
        full: false,
      }))
      for (const photo of moved) {
        if (this.shots.some((p) => p.id === photo.id)) continue
        try {
          await store.put(photo, null)
          this.shots.push(photo)
        } catch {
          safe = false
        }
      }
      for (const [entry, thumb] of legacy.cards) {
        if (this.cards.has(entry) || !thumb) continue
        const photo: PhotoMeta = { id: `card:${entry}`, kind: 'card', place: '', date: '', time: 0, starred: false, thumb, full: false }
        try {
          await store.put(photo, null)
          this.cards.set(entry, photo)
        } catch {
          safe = false
        }
      }
      this.shots.sort(newestFirst)
      this.changed()
      return safe && store.persistent
    })
  }

  /** Resolves with a note for the player, '' when all went well. */
  addShot(shot: NewPhoto, file: Blob): Promise<string> {
    return this.run(async (store) => {
      const photo: PhotoMeta = { ...shot, id: `album:${shot.time}-${++this.serial}`, kind: 'album', starred: false, full: true }
      const drop = overflow([photo, ...this.shots], ALBUM_MAX, photo.id)
      if (drop.length > 0) {
        await store.remove(drop).catch(() => {})
        this.shots = this.shots.filter((p) => !drop.includes(p.id))
      }
      const note = await this.write(store, photo, file)
      if (note !== NOTE_LOST) this.shots.unshift(photo)
      this.changed()
      return note
    })
  }

  setCard(entry: string, shot: NewPhoto, file: Blob): Promise<string> {
    return this.run(async (store) => {
      const photo: PhotoMeta = { ...shot, id: `card:${entry}`, kind: 'card', starred: false, full: true }
      const note = await this.write(store, photo, file)
      // A photo that could not be stored leaves the old one in place.
      if (note !== NOTE_LOST) this.cards.set(entry, photo)
      this.changed()
      return note
    })
  }

  /** Sets `photo.full` to what was stored. */
  private async write(store: PhotoStore, photo: PhotoMeta, file: Blob): Promise<string> {
    let freed = 0
    for (;;) {
      try {
        await store.put(photo, file)
        return freed > 0 ? NOTE_FREED : ''
      } catch (error) {
        if (!isQuotaError(error)) break
        const victim = overflow(this.shots, this.shots.length - 1, photo.id)[0]
        if (!victim) break
        await store.remove([victim]).catch(() => {})
        this.shots = this.shots.filter((p) => p.id !== victim)
        freed++
      }
    }
    photo.full = false
    try {
      await store.put(photo, null)
      return NOTE_SMALL
    } catch {
      return NOTE_LOST
    }
  }

  /** Resolves false when the star limit or a failed write stops it. */
  star(id: string, on: boolean): Promise<boolean> {
    return this.run(async (store) => {
      const photo = this.shots.find((p) => p.id === id)
      if (!photo || photo.starred === on) return !!photo
      if (on && this.starred >= STAR_MAX) return false
      const next = { ...photo, starred: on }
      try {
        await store.put(next)
      } catch {
        return false
      }
      this.shots = this.shots.map((p) => (p.id === id ? next : p))
      this.changed()
      return true
    })
  }

  remove(id: string): Promise<void> {
    return this.run(async (store) => {
      await store.remove([id])
      this.shots = this.shots.filter((p) => p.id !== id)
      this.changed()
    })
  }

  file(id: string): Promise<Blob | null> {
    return this.run((store) => store.full(id).catch(() => null))
  }

  clear(): Promise<void> {
    return this.run(async (store) => {
      await store.clear().catch(() => {})
      this.shots = []
      this.cards.clear()
      this.changed()
    })
  }
}
