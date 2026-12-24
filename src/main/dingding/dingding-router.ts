// DingTalk inbound routing: parse → drop malformed / old / duplicate / unaddressed messages →
// build the thread-less conversation identity. Admission (pair, Who-can-ask, seam) is layered on
// the onAuthorizedMessage hook by the admission-bridge subitem.
import { conversationPlaceText } from '../../shared/connectors/external-conversation-link'
import type { ConversationKey } from '../external-conversations/external-conversation-types'
import { dingdingConversationExternalId } from './dingding-addressing'
import type { DingdingCredential } from './dingding-credential-store'
import {
  DINGDING_OLD_MESSAGE_MS,
  parseDingdingBotMessage,
  stripDingdingAt,
  type DingdingInboundMessage
} from './dingding-message-parse'
import type { DingdingStateStore } from './dingding-state-store'

export { DINGDING_OLD_MESSAGE_MS }

export type DingdingRoutedInbound = {
  appKey: string
  app: DingdingCredential
  event: DingdingInboundMessage
  key: ConversationKey
  place: string
  isGroup: boolean
}

export type DingdingRouterDeps = {
  stateStore: Pick<DingdingStateStore, 'markMessageSeen'>
  getApp: (appKey: string) => DingdingCredential | null | undefined
  onAuthorizedMessage: (routed: DingdingRoutedInbound) => void | Promise<void>
  onInboundAccepted?: (appKey: string, event: DingdingInboundMessage) => void
  /** Interactive-card button tap (topic /v1.0/card/instances/callback). */
  onCardAction?: (appKey: string, raw: unknown) => boolean | void | Promise<boolean>
  now?: () => number
}

/** A DingTalk group or DM is one conversation: externalId is always the conversationId (no thread). */
export function dingdingConversationKey(conversationId: string): ConversationKey {
  return { source: 'dingding', externalId: dingdingConversationExternalId(conversationId) }
}

/**
 * The human name of a DingTalk conversation: the group title, the sender's nickname in a DM, or
 * the id when neither is known.
 */
export function dingdingPlace(
  title: string | undefined,
  isGroup: boolean,
  fallback?: string
): string {
  const trimmedTitle = title?.trim()
  if (trimmedTitle) {
    return trimmedTitle
  }
  const trimmedFallback = fallback?.trim()
  if (trimmedFallback) {
    return trimmedFallback
  }
  return isGroup ? '钉钉群' : '钉钉私聊'
}

/** The wording shared conversation links use for a DingTalk place (no thread wording). */
export function dingdingPlaceText(place: string): string {
  return conversationPlaceText({ source: 'dingding', place })
}

export class DingdingRouter {
  private readonly deps: DingdingRouterDeps
  private readonly now: () => number

  constructor(deps: DingdingRouterDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
  }

  /**
   * Handles one interactive-card callback payload (a button tap). The host's card handler decides
   * authorization and idempotency; false means the callback was refused or ignored.
   */
  async handleCardAction(appKey: string, raw: unknown): Promise<boolean> {
    if (!this.deps.onCardAction) {
      return false
    }
    return (await this.deps.onCardAction(appKey, raw)) === true
  }

  /**
   * Handles one raw robot-message callback payload. Returns true when the message was forwarded
   * to the admission hook.
   */
  async handleInbound(appKey: string, raw: unknown): Promise<boolean> {
    const parsed = parseDingdingBotMessage(raw)
    if (!parsed) {
      return false
    }
    const isGroup = parsed.conversationType === '2'
    if (!parsed.msgId || !parsed.conversationId) {
      return false
    }
    if (!parsed.senderStaffId || parsed.senderStaffId === parsed.chatbotUserId) {
      return false
    }
    const now = this.now()
    if (parsed.createAt > 0 && now - parsed.createAt > DINGDING_OLD_MESSAGE_MS) {
      return false
    }
    if (!parsed.text.trim() && !(parsed.attachments?.length ?? 0)) {
      return false
    }
    if (!this.deps.stateStore.markMessageSeen(appKey, parsed.msgId, now)) {
      return false
    }
    if (isGroup && parsed.isInAtList !== true) {
      return false
    }
    const text = isGroup ? stripDingdingAt(parsed.text, parsed.atUsers) : parsed.text.trim()
    if (!text && !(parsed.attachments?.length ?? 0)) {
      return false
    }
    const event: DingdingInboundMessage = { ...parsed, text }
    const app = this.deps.getApp(appKey)
    if (!app) {
      return false
    }
    this.deps.onInboundAccepted?.(appKey, event)
    const place = dingdingPlace(
      event.conversationTitle,
      isGroup,
      isGroup ? event.conversationId : (event.senderNick ?? event.conversationId)
    )
    await this.deps.onAuthorizedMessage({
      appKey,
      app,
      event,
      key: dingdingConversationKey(event.conversationId),
      place,
      isGroup
    })
    return true
  }
}
