/**
 * Saved race ghosts in IndexedDB, as the photo album keeps its photos
 * (`missions/idb.ts`).
 */
import { decodeGhost, encodeGhost, type GhostTrack } from './ghost'
import { memoryGhostStore, type GhostStore } from './ghost-store'

const DB_NAME = 'bernina.eagle'
const DB_VERSION = 1
const STORE = 'ghosts'

class IdbGhosts implements GhostStore {
  constructor(private readonly db: IDBDatabase) {}

  load(key: string): Promise<GhostTrack | null> {
    return new Promise((resolve) => {
      const request = this.db.transaction(STORE).objectStore(STORE).get(key)
      request.onsuccess = () => resolve(request.result instanceof ArrayBuffer ? decodeGhost(request.result) : null)
      request.onerror = () => resolve(null)
    })
  }

  save(key: string, track: GhostTrack): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).put(encodeGhost(track), key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error ?? new DOMException('transaction aborted', 'AbortError'))
    })
  }
}

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    // Another tab holds an older version open; waiting would hang the race.
    request.onblocked = () => reject(new Error('ghost store blocked'))
  })
}

let shared: Promise<GhostStore> | null = null

/** Never rejects: it falls back to memory. */
export function ghostStore(): Promise<GhostStore> {
  shared ??= (typeof indexedDB === 'undefined' ? Promise.reject(new Error('no IndexedDB')) : openIdb())
    .then((db): GhostStore => new IdbGhosts(db))
    .catch((): GhostStore => memoryGhostStore())
  return shared
}
