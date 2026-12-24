// Per-turn DingTalk streaming status card: posted when a turn starts, streamed while the turn
// works (its activity text), finalized when the turn ends. A missing template leaves it off.
import {
  DINGDING_STATUS_CARD_CONTENT_KEY,
  DINGDING_STATUS_CARD_TEMPLATE_ID
} from '../../shared/connector-bot-dingding-contract'
import {
  createDingdingStatusCard,
  dingdingStatusCardKey,
  updateDingdingStatusCard
} from './dingding-cards'
import type { DingdingRestClient } from './dingding-rest-client'
import type { DingdingStateStore } from './dingding-state-store'

export type DingdingStatusCardDeps = {
  stateStore: Pick<DingdingStateStore, 'getLink'>
  restClientFor: (appKey: string) => DingdingRestClient | null
  templateId?: string
  contentKey?: string
  now?: () => number
}

type ActiveStatusCard = {
  outTrackId: string
  appKey: string
  externalId: string
  lastText: string
}

const MAX_STATUS_TEXT = 1500

export class DingdingStatusCards {
  private readonly active = new Map<string, ActiveStatusCard>()
  private readonly deps: DingdingStatusCardDeps
  private readonly templateId: string
  private readonly contentKey: string

  constructor(deps: DingdingStatusCardDeps) {
    this.deps = deps
    this.templateId = deps.templateId ?? DINGDING_STATUS_CARD_TEMPLATE_ID
    this.contentKey = deps.contentKey ?? DINGDING_STATUS_CARD_CONTENT_KEY
  }

  get enabled(): boolean {
    return this.templateId !== ''
  }

  private key(appKey: string, externalId: string): string {
    return `${appKey}\0${externalId}`
  }

  /** Starts (or replaces) the conversation's status card for a turn begun at `turnId`. */
  async start(appKey: string, externalId: string, turnId: number, title: string): Promise<void> {
    if (!this.enabled) {
      return
    }
    const rest = this.deps.restClientFor(appKey)
    const link = this.deps.stateStore.getLink(appKey, externalId)
    if (!rest || !link) {
      return
    }
    const text = 'Thinking…'
    const outTrackId = dingdingStatusCardKey(appKey, externalId, turnId)
    try {
      const created = await createDingdingStatusCard(
        rest,
        {
          appKey,
          externalId,
          robotCode: link.robotCode,
          conversationType: link.conversationType,
          conversationId: link.conversationId,
          staffId: link.senderStaffId
        },
        outTrackId,
        { templateId: this.templateId, title, text }
      )
      if (created) {
        this.active.set(this.key(appKey, externalId), {
          outTrackId,
          appKey,
          externalId,
          lastText: text
        })
      }
    } catch {
      // A failed status card must not block the turn.
    }
  }

  /** Streams the activity text; identical consecutive text and untracked turns are skipped. */
  async update(appKey: string, externalId: string, text: string): Promise<void> {
    const card = this.active.get(this.key(appKey, externalId))
    if (!card) {
      return
    }
    const next = text.slice(0, MAX_STATUS_TEXT)
    if (!next || next === card.lastText) {
      return
    }
    card.lastText = next
    const rest = this.deps.restClientFor(appKey)
    if (!rest) {
      return
    }
    try {
      await updateDingdingStatusCard(rest, card.outTrackId, next, { key: this.contentKey })
    } catch {
      // Best-effort.
    }
  }

  /** Finalizes the conversation's status card with the ended turn's last text. */
  async end(appKey: string, externalId: string, finalText?: string): Promise<void> {
    const key = this.key(appKey, externalId)
    const card = this.active.get(key)
    if (!card) {
      return
    }
    this.active.delete(key)
    const rest = this.deps.restClientFor(appKey)
    if (!rest) {
      return
    }
    const text = (finalText ?? card.lastText).slice(0, MAX_STATUS_TEXT)
    try {
      await updateDingdingStatusCard(rest, card.outTrackId, text || 'Done', {
        key: this.contentKey,
        finalize: true
      })
    } catch {
      // Best-effort.
    }
  }

  /** The conversation a Stop-button tap on a tracked status card belongs to; null when unknown. */
  externalIdOfStop(appKey: string, outTrackId: string): string | null {
    for (const card of this.active.values()) {
      if (card.appKey === appKey && card.outTrackId === outTrackId) {
        return card.externalId
      }
    }
    return null
  }

  clearApp(appKey: string): void {
    for (const [key, card] of [...this.active.entries()]) {
      if (card.appKey === appKey) {
        this.active.delete(key)
      }
    }
  }

  clear(): void {
    this.active.clear()
  }
}
