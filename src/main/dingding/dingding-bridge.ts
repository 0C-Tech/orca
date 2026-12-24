// Admission and seam bridge for DingTalk: pair the owner, enforce Who-can-ask, then hand the
// message to the shared conversation seam under its one externalId (the conversationId).
import type { Bot } from '../../shared/bot-types'
import type {
  ConnectorAsker,
  ConnectorFailure
} from '../../shared/connectors/connector-cloud-contract'
import { connectorFailureSentence } from '../../shared/connectors/connector-failure-copy'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  deliverLocalMessage,
  localSenderRole,
  localTurnAwayNotice,
  takeLocalNotice
} from '../external-conversations/local-connector-admission'
import type {
  ConnectorRefusal,
  Delivery
} from '../external-conversations/external-conversation-types'
import { dingdingReplyAccount } from './dingding-addressing'
import type { DingdingCredential, DingdingCredentialPatch } from './dingding-credential-store'
import { completeDingdingOwnerPairing, dingdingOwnerStaffId } from './dingding-identity-lookup'
import type { DingdingInboundMessage } from './dingding-message-parse'
import { DingdingPairingCodeBook } from './dingding-pairing-codes'
import type { DingdingRoutedInbound } from './dingding-router'
import type { DingdingStateStore } from './dingding-state-store'

const NOTICE_COOLDOWN_MS = 60 * 60 * 1_000
const NOTICE_TIMEOUT_MS = 10_000
const OWNER_PAIRED_TEXT = 'Owner linked. You can message me here anytime.'
const PLACE_ID_MAX_LENGTH = 256

export type DingdingBridgeStateStore = Pick<
  DingdingStateStore,
  'recordSeenPerson' | 'listSeenPeople' | 'saveLink' | 'getLink'
>

export type DingdingBridgeDeps = {
  getBots: () => readonly Bot[]
  stateStore: DingdingBridgeStateStore
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  updateAppMetadata: (
    appKey: string,
    patch: DingdingCredentialPatch,
    expected?: (existing: DingdingCredential) => boolean
  ) => Promise<DingdingCredential | null>
  onOwnerPaired?: (
    botId: string,
    appKey: string,
    ownerStaffId: string,
    ownerName?: string
  ) => Promise<void> | void
  /** Test seam: the default posts a markdown message to the callback's sessionWebhook. */
  sendNotice?: (event: DingdingInboundMessage, text: string) => Promise<boolean | void>
  fetchFn?: typeof fetch
  now?: () => number
}

/** Posts a short markdown notice through the callback's sessionWebhook while it is still fresh. */
export async function sendDingdingSessionNotice(
  event: Pick<DingdingInboundMessage, 'sessionWebhook' | 'sessionWebhookExpiredTime'>,
  text: string,
  options: { fetchFn?: typeof fetch; now?: () => number } = {}
): Promise<boolean> {
  const webhook = event.sessionWebhook?.trim()
  if (!webhook) {
    return false
  }
  const now = (options.now ?? Date.now)()
  if (event.sessionWebhookExpiredTime !== undefined && now >= event.sessionWebhookExpiredTime) {
    return false
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), NOTICE_TIMEOUT_MS)
  try {
    const response = await (options.fetchFn ?? fetch)(webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ msgtype: 'markdown', markdown: { title: '0tan', text } }),
      signal: controller.signal
    })
    let body: unknown = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    if (!response.ok) {
      return false
    }
    if (typeof body === 'object' && body !== null && 'errcode' in body) {
      const errcode = (body as { errcode?: unknown }).errcode
      return typeof errcode === 'number' ? errcode === 0 : true
    }
    return true
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/** A readable line for a delivery the shared seam refused after admission. */
export function dingdingRefusalText(
  bot: Pick<Bot, 'name' | 'paused'>,
  role: 'owner' | 'member' | null,
  reason: ConnectorRefusal,
  failure: ConnectorFailure | undefined,
  at: number
): string {
  if (failure) {
    return connectorFailureSentence(failure, { botName: bot.name, platform: process.platform }, at)
  }
  switch (reason) {
    case 'bot_paused':
      return localTurnAwayNotice(bot, role) ?? `${bot.name} is paused.`
    case 'connectors_disabled':
      return '0tan connectors are turned off.'
    case 'agent_not_reachable':
      return `${bot.name}’s agent isn’t reachable right now.`
    case 'disk_full':
      return `This computer is out of disk space, so ${bot.name} can’t run.`
    case 'unsupported_agent':
      return `${bot.name} can’t use its agent right now.`
    case 'delivery_backlog_full':
      return `${bot.name} is busy right now. Try again shortly.`
    default:
      return `This message wasn’t sent to ${bot.name}.`
  }
}

export class DingdingBridge {
  private readonly deps: DingdingBridgeDeps
  private readonly now: () => number
  private readonly noticeCooldown = new Map<string, number>()
  private readonly pairingCodes: DingdingPairingCodeBook

  constructor(deps: DingdingBridgeDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.pairingCodes = new DingdingPairingCodeBook(this.now)
  }

  setPairingCode(appKey: string, code: string): void {
    this.pairingCodes.set(appKey, code)
  }

  getActivePairingCode(appKey: string): string | undefined {
    return this.pairingCodes.getActive(appKey)
  }

  ensurePairingCode(appKey: string): string {
    return this.pairingCodes.ensure(appKey)
  }

  clearPairingCode(appKey: string): void {
    this.pairingCodes.clear(appKey)
  }

  clearApp(appKey: string): void {
    const prefix = `${appKey}:`
    this.pairingCodes.clear(appKey)
    for (const key of this.noticeCooldown.keys()) {
      if (key.startsWith(prefix)) {
        this.noticeCooldown.delete(key)
      }
    }
  }

  /**
   * Admits one already filtered inbound message: pair, Who-can-ask, then seam.start (first) or
   * seam.send (the same externalId again). Refusals never reach the seam.
   */
  async dispatchInbound(routed: DingdingRoutedInbound): Promise<Delivery | null> {
    const { appKey, app, event, key, place, isGroup } = routed
    const bot = this.deps.getBots().find((candidate) => candidate.id === app.botId)
    const senderStaffId = event.senderStaffId
    if (!bot || !senderStaffId) {
      return null
    }
    const now = this.now()
    this.deps.stateStore.recordSeenPerson(appKey, senderStaffId, event.senderNick ?? '', now)

    const ownerStaffId = dingdingOwnerStaffId(bot, appKey, app)
    if (!isGroup && !ownerStaffId) {
      if (await this.tryPairOwner(routed, senderStaffId)) {
        return null
      }
      const code = this.pairingCodes.ensure(appKey)
      await this.deliverNotice(event, `pair ${code}`)
      return null
    }

    const role = localSenderRole(bot, 'dingding', appKey, ownerStaffId, senderStaffId)
    if (!role || bot.paused) {
      await this.sendTurnAwayNotice(routed, bot, role)
      return null
    }

    const seam = this.deps.seam()
    if (!seam) {
      return null
    }
    if (isStopCommand(event.text)) {
      return seam.cancel(this.deps.host(), key, `stop_${appKey}_${now}`)
    }
    this.deps.stateStore.saveLink({
      appKey,
      conversationId: event.conversationId,
      conversationType: event.conversationType,
      botId: bot.id,
      ...(place ? { title: place } : {}),
      senderStaffId,
      ...(event.senderNick ? { senderNick: event.senderNick } : {}),
      robotCode: app.robotCode,
      ...(event.sessionWebhook ? { sessionWebhook: event.sessionWebhook } : {}),
      ...(event.sessionWebhookExpiredTime !== undefined
        ? { sessionWebhookExpiredTime: event.sessionWebhookExpiredTime }
        : {}),
      updatedAt: now
    })

    const asker: ConnectorAsker = {
      userId: senderStaffId,
      ...(event.senderNick ? { name: event.senderNick } : {}),
      role,
      place: {
        kind: isGroup ? 'group_message' : 'direct_message',
        id: (place.trim() || event.conversationId).slice(0, PLACE_ID_MAX_LENGTH)
      },
      text: event.text,
      context: []
    }
    const delivery = await deliverLocalMessage(seam, this.deps.host(), key, event.msgId, {
      agent: bot.agent,
      target: { kind: 'bot', botId: bot.id },
      prompt: event.text,
      asker,
      reply: { account: dingdingReplyAccount(event.conversationId) }
    })
    if (delivery.outcome === 'refused') {
      const text = dingdingRefusalText(bot, role, delivery.reason, delivery.failure, now)
      await this.deliverNotice(event, text)
    }
    return delivery
  }

  private async tryPairOwner(
    routed: DingdingRoutedInbound,
    senderStaffId: string
  ): Promise<boolean> {
    const { appKey, app, event } = routed
    if (!this.pairingCodes.consumeMatch(appKey, senderStaffId, event.text, false)) {
      return false
    }
    const paired = await completeDingdingOwnerPairing(
      { updateAppMetadata: this.deps.updateAppMetadata },
      app,
      senderStaffId,
      event.senderNick,
      this.deps.onOwnerPaired
    )
    if (paired) {
      this.pairingCodes.clear(appKey)
      await this.deliverNotice(event, OWNER_PAIRED_TEXT)
    }
    return true
  }

  private async sendTurnAwayNotice(
    routed: DingdingRoutedInbound,
    bot: Bot,
    role: 'owner' | 'member' | null
  ): Promise<void> {
    const text = localTurnAwayNotice(bot, role)
    if (!text) {
      return
    }
    const now = this.now()
    for (const [key, sentAt] of this.noticeCooldown) {
      if (now - sentAt >= NOTICE_COOLDOWN_MS) {
        this.noticeCooldown.delete(key)
      }
    }
    const key = `${routed.appKey}:${routed.event.conversationId}:${routed.event.senderStaffId}:${
      bot.paused ? 'paused' : 'unauthorized'
    }`
    if (!takeLocalNotice(this.noticeCooldown, key, now)) {
      return
    }
    if (!(await this.deliverNotice(routed.event, text))) {
      this.noticeCooldown.delete(key)
    }
  }

  private async deliverNotice(event: DingdingInboundMessage, text: string): Promise<boolean> {
    if (this.deps.sendNotice) {
      return (await this.deps.sendNotice(event, text)) !== false
    }
    return sendDingdingSessionNotice(event, text, {
      ...(this.deps.fetchFn ? { fetchFn: this.deps.fetchFn } : {}),
      now: this.now
    })
  }
}

/** The shared stop verbs: a plain "stop" or "停" cancels the conversation's current turn. */
export function isStopCommand(text: string): boolean {
  const normalized = text.trim().toLowerCase()
  return normalized === 'stop' || normalized === '停'
}
