import { MemoryStore, type PhotoMeta, type PhotoStore } from './store'

const DB_NAME = 'bernina.photos'
const DB_VERSION = 1

function done(request: IDBRequest): Promise<void> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })
}

/** Resolves when the transaction commits; a quota error surfaces here, not on the request. */
function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new DOMException('transaction aborted', 'AbortError'))
  })
}

class IdbStore implements PhotoStore {
  readonly persistent = true

  constructor(private readonly db: IDBDatabase) {}

  async all(): Promise<PhotoMeta[]> {
    const request = this.db.transaction('meta').objectStore('meta').getAll()
    await done(request)
    return request.result as PhotoMeta[]
  }

  async put(meta: PhotoMeta, full?: Blob | null): Promise<void> {
    const tx = this.db.transaction(['meta', 'full'], 'readwrite')
    tx.objectStore('meta').put(meta)
    if (full) tx.objectStore('full').put(full, meta.id)
    else if (full === null) tx.objectStore('full').delete(meta.id)
    await committed(tx)
  }

  async full(id: string): Promise<Blob | null> {
    const request = this.db.transaction('full').objectStore('full').get(id)
    await done(request)
    return request.result instanceof Blob ? request.result : null
  }

  async remove(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return
    const tx = this.db.transaction(['meta', 'full'], 'readwrite')
    for (const id of ids) {
      tx.objectStore('meta').delete(id)
      tx.objectStore('full').delete(id)
    }
    await committed(tx)
  }

  async clear(): Promise<void> {
    const tx = this.db.transaction(['meta', 'full'], 'readwrite')
    tx.objectStore('meta').clear()
    tx.objectStore('full').clear()
    await committed(tx)
  }
}

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'id' })
      if (!db.objectStoreNames.contains('full')) db.createObjectStore('full')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    // Another tab holds an older version open; waiting would hang the journal.
    request.onblocked = () => reject(new Error('photo store blocked'))
  })
}

let shared: Promise<PhotoStore> | null = null

/** Never rejects: it falls back to memory. */
export function photoStore(): Promise<PhotoStore> {
  shared ??= (typeof indexedDB === 'undefined' ? Promise.reject(new Error('no IndexedDB')) : openIdb())
    .then((db): PhotoStore => new IdbStore(db))
    .catch((): PhotoStore => new MemoryStore())
  return shared
}
