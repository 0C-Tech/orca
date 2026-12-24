// Local async JSON state for DingTalk: a 7-day persisted msgId dedup table (the host loads it on
// start, so a restarted host still ignores messages it already saw).
import {
  pairKey,
  readDingdingSnapshotFile,
  serializeDingdingSnapshot,
  writeDingdingSnapshotFile,
  type DingdingLinkRecord,
  type DingdingPendingCard,
  type DingdingSeenPerson,
  type DingdingSentReply
} from './dingding-state-codec'

export const DINGDING_SEEN_MESSAGE_TTL_MS = 7 * 24 * 60 * 60 * 1_000
export const DINGDING_MAX_SEEN_MESSAGES = 50_000
export const DINGDING_MAX_SEEN_PEOPLE_PER_APP = 2_000
export const DINGDING_SENT_REPLY_TTL_MS = 7 * 24 * 60 * 60 * 1_000
export const DINGDING_MAX_SENT_REPLIES = 10_000
const PRUNE_EVERY_INSERTS = 100
const DEFAULT_PERSIST_DEBOUNCE_MS = 50

function sentReplyKey(appKey: string, deliveryId: string, partIndex: number): string {
  return `${appKey}\0${deliveryId}\0${partIndex}`
}

export class DingdingStateStore {
  private readonly filePath: string
  private readonly seenMessages = new Map<
    string,
    { appKey: string; msgId: string; seenAt: number }
  >()
  private readonly seenPeople = new Map<string, DingdingSeenPerson>()
  private readonly links = new Map<string, DingdingLinkRecord>()
  private readonly sentReplies = new Map<string, DingdingSentReply>()
  private readonly pendingCards = new Map<string, DingdingPendingCard>()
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
      for (const person of res.snapshot.seenPeople ?? []) {
        this.seenPeople.set(pairKey(person.appKey, person.staffId), person)
      }
      for (const link of res.snapshot.links ?? []) {
        this.links.set(pairKey(link.appKey, link.conversationId), link)
      }
      for (const sent of res.snapshot.sentReplies ?? []) {
        this.sentReplies.set(sentReplyKey(sent.appKey, sent.deliveryId, sent.partIndex), sent)
      }
      for (const card of res.snapshot.pendingCards ?? []) {
        this.pendingCards.set(card.outTrackId, card)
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

  /** Remembers a sender so Who-can-ask can offer the people this app has already heard from. */
  recordSeenPerson(
    appKey: string,
    staffId: string,
    name: string = '',
    now: number = Date.now()
  ): void {
    const key = pairKey(appKey, staffId)
    const existing = this.seenPeople.get(key)
    this.seenPeople.set(key, {
      appKey,
      staffId,
      name: name !== '' ? name : (existing?.name ?? ''),
      lastSeenAt: now
    })
    this.capSeenPeople(appKey)
    this.schedulePersist()
  }

  listSeenPeople(appKey: string): DingdingSeenPerson[] {
    return [...this.seenPeople.values()]
      .filter((person) => person.appKey === appKey)
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
  }

  /** Upserts the reply target of a conversation; the latest callback's webhook wins. */
  saveLink(
    input: Omit<DingdingLinkRecord, 'updatedAt'> & { updatedAt?: number }
  ): DingdingLinkRecord {
    const saved: DingdingLinkRecord = { ...input, updatedAt: input.updatedAt ?? Date.now() }
    this.links.set(pairKey(saved.appKey, saved.conversationId), saved)
    this.schedulePersist()
    return saved
  }

  getLink(appKey: string, conversationId: string): DingdingLinkRecord | undefined {
    return this.links.get(pairKey(appKey, conversationId))
  }

  /** The conversations this app has a reply target for; reply delivery only drains these. */
  listLinks(appKey: string): DingdingLinkRecord[] {
    return [...this.links.values()].filter((link) => link.appKey === appKey)
  }

  /** True while this reply part's delivery is still remembered (7-day TTL). */
  isReplyPartSent(
    appKey: string,
    deliveryId: string,
    partIndex: number,
    now: number = Date.now()
  ): boolean {
    const entry = this.sentReplies.get(sentReplyKey(appKey, deliveryId, partIndex))
    return entry !== undefined && entry.sentAt >= now - DINGDING_SENT_REPLY_TTL_MS
  }

  /** Remembers a part only after DingTalk accepted it, so a retry skips the parts already sent. */
  markReplyPartSent(
    appKey: string,
    deliveryId: string,
    partIndex: number,
    now: number = Date.now()
  ): void {
    this.pruneSentReplies(now)
    const key = sentReplyKey(appKey, deliveryId, partIndex)
    const sent: DingdingSentReply = { appKey, deliveryId, partIndex, sentAt: now }
    this.sentReplies.delete(key)
    this.sentReplies.set(key, sent)
    for (const oldest of this.sentReplies.keys()) {
      if (this.sentReplies.size <= DINGDING_MAX_SENT_REPLIES) {
        break
      }
      this.sentReplies.delete(oldest)
    }
    this.schedulePersist()
  }

  pruneSentReplies(now: number = Date.now()): number {
    const cutoff = now - DINGDING_SENT_REPLY_TTL_MS
    let removed = 0
    for (const [key, entry] of this.sentReplies) {
      if (entry.sentAt < cutoff) {
        this.sentReplies.delete(key)
        removed += 1
      }
    }
    if (removed > 0) {
      this.schedulePersist()
    }
    return removed
  }

  /** Remembers a delivered prompt card so a restart can retire it instead of leaving live buttons. */
  addPendingCard(card: DingdingPendingCard): void {
    this.pendingCards.set(card.outTrackId, card)
    this.schedulePersist()
  }

  getPendingCard(outTrackId: string): DingdingPendingCard | undefined {
    return this.pendingCards.get(outTrackId)
  }

  removePendingCard(outTrackId: string): void {
    if (this.pendingCards.delete(outTrackId)) {
      this.schedulePersist()
    }
  }

  listPendingCards(appKey?: string): DingdingPendingCard[] {
    const cards = [...this.pendingCards.values()]
    return appKey === undefined ? cards : cards.filter((card) => card.appKey === appKey)
  }

  purgeApp(appKey: string): void {
    let changed = false
    for (const [key, entry] of this.seenMessages) {
      if (entry.appKey === appKey) {
        this.seenMessages.delete(key)
        changed = true
      }
    }
    for (const [key, person] of this.seenPeople) {
      if (person.appKey === appKey) {
        this.seenPeople.delete(key)
        changed = true
      }
    }
    for (const [key, link] of this.links) {
      if (link.appKey === appKey) {
        this.links.delete(key)
        changed = true
      }
    }
    for (const [key, sent] of this.sentReplies) {
      if (sent.appKey === appKey) {
        this.sentReplies.delete(key)
        changed = true
      }
    }
    for (const card of this.pendingCards.values()) {
      if (card.appKey === appKey) {
        this.pendingCards.delete(card.outTrackId)
        changed = true
      }
    }
    if (changed) {
      this.schedulePersist()
    }
  }

  private capSeenPeople(appKey: string): void {
    const people = this.listSeenPeople(appKey)
    for (const person of people.slice(DINGDING_MAX_SEEN_PEOPLE_PER_APP)) {
      this.seenPeople.delete(pairKey(appKey, person.staffId))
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
        seenPeople: [...this.seenPeople.values()],
        links: [...this.links.values()],
        ...(this.sentReplies.size > 0 ? { sentReplies: [...this.sentReplies.values()] } : {}),
        ...(this.pendingCards.size > 0 ? { pendingCards: [...this.pendingCards.values()] } : {})
      })
    )
  }
}
