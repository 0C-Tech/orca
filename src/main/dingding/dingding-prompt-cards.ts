// Wires the shared ConnectorPromptCards state machine to DingTalk's interactive prompt cards:
// posting a card, keeping it in local state, retiring it when answered/superseded/turn-ended.
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import {
  ConnectorPromptCards,
  type PromptCardRetirement
} from '../external-conversations/connector-prompt-cards'
import {
  postDingdingPromptCard,
  retireDingdingPromptCards,
  type DingdingPromptCard
} from './dingding-cards'
import type { DingdingRestClient } from './dingding-rest-client'
import type { DingdingStateStore } from './dingding-state-store'

export type DingdingPromptCardsDeps = {
  stateStore: Pick<
    DingdingStateStore,
    'getLink' | 'addPendingCard' | 'getPendingCard' | 'removePendingCard' | 'listPendingCards'
  >
  restClientFor: (appKey: string) => DingdingRestClient | null
  listAppKeys: () => readonly string[]
  /** Console-built interactive-card template for prompts; empty leaves prompts as text only. */
  templateId: string
}

export class DingdingPromptCards {
  readonly cards: ConnectorPromptCards<DingdingPromptCard>
  private readonly deps: DingdingPromptCardsDeps

  constructor(deps: DingdingPromptCardsDeps) {
    this.deps = deps
    this.cards = new ConnectorPromptCards<DingdingPromptCard>((card) => card.outTrackId)
  }

  /** The app a conversation belongs to; its reply link is the only place a conversation is known. */
  appKeyForExternalId(externalId: string): string | undefined {
    for (const appKey of this.deps.listAppKeys()) {
      if (this.deps.stateStore.getLink(appKey, externalId)) {
        return appKey
      }
    }
    return undefined
  }

  find(outTrackId: string): DingdingPromptCard | undefined {
    return this.cards.find(outTrackId)
  }

  /** One seam event drives the shared state machine; returns true when it owned the event. */
  async handle(event: ConversationEvent): Promise<boolean> {
    if (event.conversation.source !== 'dingding') {
      return false
    }
    const { externalId } = event.conversation
    const appKey = this.appKeyForExternalId(externalId)
    if (!appKey) {
      return false
    }
    const rest = this.deps.restClientFor(appKey)
    if (!rest) {
      return false
    }
    return this.cards.handle(event, {
      post: async (prompt) => {
        const link = this.deps.stateStore.getLink(appKey, externalId)
        if (!link) {
          throw new Error('no DingTalk conversation to post the prompt card to')
        }
        const card = await postDingdingPromptCard(
          rest,
          {
            appKey,
            externalId,
            robotCode: link.robotCode,
            conversationType: link.conversationType,
            conversationId: link.conversationId,
            staffId: link.senderStaffId
          },
          prompt,
          { templateId: this.deps.templateId }
        )
        if (card) {
          this.deps.stateStore.addPendingCard({
            outTrackId: card.outTrackId,
            appKey,
            externalId,
            promptId: card.promptId
          })
        }
        return card
      },
      retire: async (cards, why) => {
        for (const card of cards) {
          this.deps.stateStore.removePendingCard(card.outTrackId)
        }
        await retireDingdingPromptCards(rest, cards, why)
      }
    })
  }

  /** Drops one answered card and retires it on DingTalk. */
  async settleCard(card: DingdingPromptCard, why: PromptCardRetirement): Promise<void> {
    this.deps.stateStore.removePendingCard(card.outTrackId)
    if (!this.cards.drop(card)) {
      return
    }
    const rest = this.deps.restClientFor(card.appKey)
    await retireDingdingPromptCards(rest, [card], why)
  }

  /** Forgets the app's cards (disconnect/stop): no more clicks on them are answered. */
  async clearApp(appKey: string): Promise<void> {
    const entries = this.deps.stateStore.listPendingCards(appKey)
    const cards = entries
      .map((entry) => this.cards.find(entry.outTrackId))
      .filter((card): card is DingdingPromptCard => card !== undefined)
    for (const entry of entries) {
      this.deps.stateStore.removePendingCard(entry.outTrackId)
    }
    if (cards.length > 0) {
      await retireDingdingPromptCards(this.deps.restClientFor(appKey), cards, { kind: 'closed' })
    }
  }

  clear(): void {
    this.cards.clear()
  }
}
