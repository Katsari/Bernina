// IndexedDB, because it holds full-size blobs far past localStorage's 5 MB.
// Without it (blocked storage, old private windows, Node) a memory store lasts the visit.

export interface PhotoMeta {
  /** `album:<ms>-<random>` for a photo mode shot, `card:<entry id>` for a journal entry's photo. */
  id: string
  kind: 'album' | 'card'
  place: string
  /** Local date, YYYY-MM-DD, '' when unknown. */
  date: string
  /** ms since 1970; 0 for a migrated photo. */
  time: number
  starred: boolean
  thumb: string
  /** True when `full` holds the full-size file. False for a migrated photo or when storage was full. */
  full: boolean
}

export interface PhotoStore {
  readonly persistent: boolean
  all(): Promise<PhotoMeta[]>
  /** A null `full` removes the stored file; undefined leaves it. Rejects on a full disk. */
  put(meta: PhotoMeta, full?: Blob | null): Promise<void>
  full(id: string): Promise<Blob | null>
  remove(ids: readonly string[]): Promise<void>
  clear(): Promise<void>
}

export function isQuotaError(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED'
}

/** `limitBytes` makes `put` fail as a full disk would, for the tests. */
export class MemoryStore implements PhotoStore {
  readonly persistent = false
  private readonly metas = new Map<string, PhotoMeta>()
  private readonly files = new Map<string, Blob>()

  constructor(private readonly limitBytes = Infinity) {}

  async all(): Promise<PhotoMeta[]> {
    return [...this.metas.values()].map((m) => ({ ...m }))
  }

  async put(meta: PhotoMeta, full?: Blob | null): Promise<void> {
    const file = full === undefined ? this.files.get(meta.id) : full
    let used = (file?.size ?? 0) + meta.thumb.length
    for (const [id, f] of this.files) if (id !== meta.id) used += f.size
    for (const [id, m] of this.metas) if (id !== meta.id) used += m.thumb.length
    if (used > this.limitBytes) throw new DOMException('memory store full', 'QuotaExceededError')
    this.metas.set(meta.id, { ...meta })
    if (file) this.files.set(meta.id, file)
    else this.files.delete(meta.id)
  }

  bytes(): number {
    let used = 0
    for (const f of this.files.values()) used += f.size
    for (const m of this.metas.values()) used += m.thumb.length
    return used
  }

  async full(id: string): Promise<Blob | null> {
    return this.files.get(id) ?? null
  }

  async remove(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      this.metas.delete(id)
      this.files.delete(id)
    }
  }

  async clear(): Promise<void> {
    this.metas.clear()
    this.files.clear()
  }
}
