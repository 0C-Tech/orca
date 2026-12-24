// Local async JSON state for DingTalk: a 7-day persisted msgId dedup table (the host loads it on
// start, so a restarted host still ignores messages it already saw).
import {
  pairKey,
  readDingdingSnapshotFile,
  serializeDingdingSnapshot,
  writeDingdingSnapshotFile,
  type DingdingStateSnapshot
} from './dingding-state-codec'

export const DINGDING_SEEN_MESSAGE_TTL_MS = 7 * 24 * 60 * 60 * 1_000
export const DINGDING_MAX_SEEN_MESSAGES = 50_000
const PRUNE_EVERY_INSERTS = 100
const DEFAULT_PERSIST_DEBOUNCE_MS = 50

type ExtraSnapshotFields = Pick<DingdingStateSnapshot, 'seenPeople' | 'links' | 'sentReplies'>

export class DingdingStateStore {
  private readonly filePath: string
  private readonly seenMessages = new Map<
    string,
    { appKey: string; msgId: string; seenAt: number }
  >()
  private extras: ExtraSnapshotFields = {}
  private insertsSincePrune = 0
  private dirty = false
  private closed = false
  // Nothing is written until a load succeeds, so an unreadable file is never overwritten.
  private loaded = false
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  private flushChain: Promise<void> = Promise.resolve()
  private lastWriteError: unknown = null
  private readonly persistDebounceMs: number

  constructor(filePath: string = ':memory:', options?: { persistDebounceMs?: number }) {
    this.filePath = filePath
    this.persistDebounceMs = options?.persistDebounceMs ?? DEFAULT_PERSIST_DEBOUNCE_MS
  }

  get path(): string {
    return this.filePath
  }

  async load(): Promise<void> {
    if (this.filePath === ':memory:' || this.loaded) {
      return
    }
    await this.readSnapshot()
    if (this.loaded && this.dirty) {
      this.schedulePersist()
    }
  }

  private async readSnapshot(): Promise<void> {
    const res = await readDingdingSnapshotFile(this.filePath)
    if (res.status === 'error') {
      return
    }
    if (res.status === 'ok') {
      for (const seen of res.snapshot.seenMessages) {
        this.seenMessages.set(pairKey(seen.appKey, seen.msgId), seen)
      }
      this.extras = {
        ...(res.snapshot.seenPeople !== undefined ? { seenPeople: res.snapshot.seenPeople } : {}),
        ...(res.snapshot.links !== undefined ? { links: res.snapshot.links } : {}),
        ...(res.snapshot.sentReplies !== undefined ? { sentReplies: res.snapshot.sentReplies } : {})
      }
    }
    this.loaded = true
  }

  /** Returns true on first sight of `(appKey, msgId)`, false on duplicate within the 7-day TTL. */
  markMessageSeen(appKey: string, msgId: string, now: number = Date.now()): boolean {
    const cutoff = now - DINGDING_SEEN_MESSAGE_TTL_MS
    const key = pairKey(appKey, msgId)
    const existing = this.seenMessages.get(key)
    if (existing && existing.seenAt >= cutoff) {
      return false
    }
    this.seenMessages.delete(key)
    this.seenMessages.set(key, { appKey, msgId, seenAt: now })
    for (const oldest of this.seenMessages.keys()) {
      if (this.seenMessages.size <= DINGDING_MAX_SEEN_MESSAGES) {
        break
      }
      this.seenMessages.delete(oldest)
    }
    this.insertsSincePrune += 1
    this.schedulePersist()
    if (this.insertsSincePrune >= PRUNE_EVERY_INSERTS) {
      this.insertsSincePrune = 0
      this.pruneSeenMessages(now)
    }
    return true
  }

  getLastInboundMessageAt(appKey: string): number | undefined {
    let latest: number | undefined
    for (const entry of this.seenMessages.values()) {
      if (entry.appKey === appKey && (latest === undefined || entry.seenAt > latest)) {
        latest = entry.seenAt
      }
    }
    return latest
  }

  pruneSeenMessages(now: number = Date.now()): number {
    const cutoff = now - DINGDING_SEEN_MESSAGE_TTL_MS
    let removed = 0
    for (const [key, entry] of this.seenMessages) {
      if (entry.seenAt < cutoff) {
        this.seenMessages.delete(key)
        removed += 1
      }
    }
    if (removed > 0) {
      this.schedulePersist()
    }
    return removed
  }

  purgeApp(appKey: string): void {
    let changed = false
    for (const [key, entry] of this.seenMessages) {
      if (entry.appKey === appKey) {
        this.seenMessages.delete(key)
        changed = true
      }
    }
    if (changed) {
      this.schedulePersist()
    }
  }

  async flush(options?: { throwOnError?: boolean }): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    if (options?.throwOnError && this.filePath !== ':memory:' && !this.loaded) {
      throw new Error('Dingding state store is not loaded')
    }
    if (this.dirty && this.loaded) {
      this.enqueuePersist()
    }
    await this.flushChain
    if (options?.throwOnError && this.lastWriteError !== null) {
      throw this.lastWriteError
    }
  }

  /** Writes what the debounce still holds, then stops persisting. */
  close(): void {
    void this.flush()
    this.closed = true
  }

  // Debounced: a busy tenant delivers every group message, and each one would rewrite the file.
  private schedulePersist(): void {
    if (this.filePath === ':memory:' || this.closed) {
      return
    }
    this.dirty = true
    if (this.persistTimer || !this.loaded) {
      return
    }
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      this.enqueuePersist()
    }, this.persistDebounceMs)
    this.persistTimer.unref?.()
  }

  private enqueuePersist(): void {
    this.flushChain = this.flushChain
      .then(async () => {
        if (!this.dirty) {
          return
        }
        this.dirty = false
        await this.writeSnapshot()
        this.lastWriteError = null
      })
      .catch((error) => {
        this.dirty = true
        this.lastWriteError = error
        console.warn('[dingding] Failed to persist state file:', error)
      })
  }

  private async writeSnapshot(): Promise<void> {
    await writeDingdingSnapshotFile(
      this.filePath,
      serializeDingdingSnapshot({
        version: 1,
        seenMessages: [...this.seenMessages.values()],
        ...this.extras
      })
    )
  }
}
