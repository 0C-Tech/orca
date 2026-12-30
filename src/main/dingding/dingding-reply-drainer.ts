// Drains filled DingTalk rows from the shared reply outbox: sessionWebhook while fresh, then the
// proactive robot API; long answers are split losslessly and already-delivered parts are skipped.
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import {
  drainLocalReplies,
  localReplyText
} from '../external-conversations/local-connector-replies'
import { dingdingReplyAccount } from '../external-conversations/dingding-addressing'
import { dingdingMarkdown, splitDingdingMarkdown } from './dingding-format'
import type { DingdingRestClient } from './dingding-rest-client'
import type { DingdingLinkRecord } from './dingding-state-codec'
import type { DingdingStateStore } from './dingding-state-store'

const OUTBOX_PAGE_SIZE = 50
const OUTBOX_RETRY_BASE_MS = 1_000
const OUTBOX_RETRY_MAX_MS = 30_000
/** A webhook this close to expiry is not worth trying: an async answer is already late. */
export const DINGDING_WEBHOOK_FRESH_MARGIN_MS = 30_000

type FilledRow = JournalConnectorReplyRow & {
  fill: NonNullable<JournalConnectorReplyRow['fill']>
}

export type DingdingReplyDrainerDeps = {
  stateStore: Pick<
    DingdingStateStore,
    'listLinks' | 'getLink' | 'isReplyPartSent' | 'markReplyPartSent' | 'flush'
  >
  getClient: (appKey: string) => DingdingRestClient | null
  listAppKeys: () => string[]
  replyJournal?: () => ConnectorReplyJournal | null
  getBotNameForApp?: (appKey: string) => string
  now?: () => number
  retryBaseMs?: number
}

export class DingdingReplyDrainer {
  private readonly deps: DingdingReplyDrainerDeps
  private readonly now: () => number
  private readonly retryBaseMs: number
  private readonly running = new Map<string, Promise<void>>()
  private readonly again = new Set<string>()
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly retryAttempts = new Map<string, number>()
  private readonly drainTokens = new Map<string, object>()

  constructor(deps: DingdingReplyDrainerDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.retryBaseMs = deps.retryBaseMs ?? OUTBOX_RETRY_BASE_MS
  }

  stop(): void {
    this.drainTokens.clear()
    this.again.clear()
    for (const timer of this.retryTimers.values()) {
      clearTimeout(timer)
    }
    this.retryTimers.clear()
    this.retryAttempts.clear()
  }

  clearApp(appKey: string): void {
    this.drainTokens.delete(appKey)
    this.again.delete(appKey)
    const timer = this.retryTimers.get(appKey)
    if (timer) {
      clearTimeout(timer)
      this.retryTimers.delete(appKey)
    }
    this.retryAttempts.delete(appKey)
  }

  async drain(onlyAppKey?: string): Promise<void> {
    const journal = this.deps.replyJournal?.() ?? null
    if (!journal) {
      return
    }
    const appKeys = onlyAppKey ? [onlyAppKey] : this.deps.listAppKeys()
    await Promise.all(appKeys.map((appKey) => this.drainAppSingleFlight(journal, appKey)))
  }

  private drainAppSingleFlight(journal: ConnectorReplyJournal, appKey: string): Promise<void> {
    const existing = this.running.get(appKey)
    if (existing) {
      this.again.add(appKey)
      return existing
    }
    const run = (async () => {
      do {
        this.again.delete(appKey)
        await this.drainApp(journal, appKey)
      } while (this.again.has(appKey))
    })().finally(() => {
      this.running.delete(appKey)
    })
    this.running.set(appKey, run)
    return run
  }

  private async drainApp(journal: ConnectorReplyJournal, appKey: string): Promise<void> {
    if (!this.deps.getClient(appKey)) {
      return
    }
    const token = this.drainTokens.get(appKey) ?? {}
    this.drainTokens.set(appKey, token)
    let hadFailure = false
    for (const link of this.deps.stateStore.listLinks(appKey)) {
      const account = dingdingReplyAccount(link.conversationId)
      let after: string | null = null
      for (;;) {
        let page: JournalConnectorReplyRow[]
        try {
          page = await journal.readOwed(account, after, OUTBOX_PAGE_SIZE)
        } catch (error) {
          console.warn('[dingding] could not read reply outbox', error)
          hadFailure = true
          break
        }
        after = page.at(-1)?.deliveryId ?? after
        await drainLocalReplies(
          journal,
          account,
          'dingding',
          page,
          async (first) => {
            if (this.drainTokens.get(appKey) !== token) {
              return false
            }
            return this.sendAnswer(appKey, first)
          },
          (error) => {
            hadFailure = true
            console.warn('[dingding] reply delivery failed; will retry', {
              appKeyTail: appKey.slice(-4),
              error: error instanceof Error ? error.name : 'unknown'
            })
          }
        )
        if (this.drainTokens.get(appKey) !== token) {
          return
        }
        if (page.length < OUTBOX_PAGE_SIZE) {
          break
        }
      }
      if (this.drainTokens.get(appKey) !== token) {
        return
      }
    }
    if (hadFailure) {
      this.scheduleRetry(appKey)
      return
    }
    this.retryAttempts.delete(appKey)
  }

  /** Returns false when the row has no persisted reply target: owed, but never guessed or sent. */
  private async sendAnswer(appKey: string, row: FilledRow): Promise<boolean> {
    const client = this.deps.getClient(appKey)
    if (!client) {
      throw new Error('dingding_reply_client_missing')
    }
    const externalId = row.conversation.externalId
    const text = localReplyText(row.fill, this.deps.getBotNameForApp?.(appKey))
    if (text === null) {
      return true
    }
    const link = this.deps.stateStore.getLink(appKey, externalId)
    if (!link || link.conversationId !== externalId) {
      console.warn('[dingding] reply target link missing; leaving the row unsent', {
        appKeyTail: appKey.slice(-4),
        externalIdTail: externalId.slice(-4)
      })
      return false
    }
    const chunks = splitDingdingMarkdown(text)
    if (chunks.length === 0) {
      return true
    }
    const deliveryId = row.fill.answerDeliveryId
    for (let partIndex = 0; partIndex < chunks.length; partIndex += 1) {
      if (this.deps.stateStore.isReplyPartSent(appKey, deliveryId, partIndex, this.now())) {
        continue
      }
      await this.sendPart(client, link, chunks[partIndex]!)
      this.deps.stateStore.markReplyPartSent(appKey, deliveryId, partIndex, this.now())
      await this.deps.stateStore.flush()
    }
    return true
  }

  private async sendPart(
    client: DingdingRestClient,
    link: DingdingLinkRecord,
    chunk: string
  ): Promise<void> {
    const markdown = dingdingMarkdown(chunk)
    if (this.isWebhookFresh(link)) {
      try {
        await client.sendSessionWebhook(link.sessionWebhook!, markdown)
        return
      } catch {
        // The webhook went stale or was rejected: the proactive API still has to deliver this part.
      }
    }
    await this.sendProactive(client, link, markdown)
  }

  private isWebhookFresh(link: DingdingLinkRecord): boolean {
    if (!link.sessionWebhook) {
      return false
    }
    return (
      link.sessionWebhookExpiredTime !== undefined &&
      this.now() < link.sessionWebhookExpiredTime - DINGDING_WEBHOOK_FRESH_MARGIN_MS
    )
  }

  private async sendProactive(
    client: DingdingRestClient,
    link: DingdingLinkRecord,
    markdown: ReturnType<typeof dingdingMarkdown>
  ): Promise<void> {
    if (link.conversationType === '1') {
      if (!link.senderStaffId) {
        throw new Error('dingding_reply_target_missing')
      }
      await client.sendProactiveSingle(link.robotCode, link.senderStaffId, markdown)
      return
    }
    if (link.conversationType === '2') {
      await client.sendProactiveGroup(link.robotCode, link.conversationId, markdown)
      return
    }
    throw new Error('dingding_reply_target_invalid')
  }

  private scheduleRetry(appKey: string): void {
    if (this.retryTimers.has(appKey)) {
      return
    }
    const attempt = this.retryAttempts.get(appKey) ?? 0
    this.retryAttempts.set(appKey, attempt + 1)
    const delayMs = Math.min(OUTBOX_RETRY_MAX_MS, this.retryBaseMs * 2 ** attempt)
    const timer = setTimeout(() => {
      this.retryTimers.delete(appKey)
      void this.drain(appKey)
    }, delayMs)
    timer.unref?.()
    this.retryTimers.set(appKey, timer)
  }
}
