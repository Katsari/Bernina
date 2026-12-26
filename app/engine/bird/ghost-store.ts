/**
 * Where race ghosts are kept, one per leg and condition: the store's
 * contract and a store in memory, used where IndexedDB is missing or
 * blocked (`ghost-idb.ts`), so a ghost then lasts for the visit.
 */
import { decodeGhost, encodeGhost, type GhostTrack } from './ghost'

export interface GhostStore {
  load(key: string): Promise<GhostTrack | null>
  save(key: string, track: GhostTrack): Promise<void>
}

class MemoryGhosts implements GhostStore {
  private readonly ghosts = new Map<string, ArrayBuffer>()
  async load(key: string): Promise<GhostTrack | null> {
    const bytes = this.ghosts.get(key)
    return bytes ? decodeGhost(bytes) : null
  }
  async save(key: string, track: GhostTrack): Promise<void> {
    this.ghosts.set(key, encodeGhost(track))
  }
}

export function memoryGhostStore(): GhostStore {
  return new MemoryGhosts()
}
