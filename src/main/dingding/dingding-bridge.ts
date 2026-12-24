// Admission and seam bridge for DingTalk: pair the owner, enforce Who-can-ask, then hand the
// message to the shared conversation seam under its one externalId (the conversationId).
import { botDingdingApps, type Bot } from '../../shared/bot-types'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  canActOnLocalConversation,
  deliverLocalMessage,
  localSenderRole,
  localTurnAwayNotice,
  takeLocalNotice
} from '../external-conversations/local-connector-admission'
import type { Delivery } from '../external-conversations/external-conversation-types'
import { dingdingReplyAccount } from './dingding-addressing'
import {
  dingdingRefusalText,
  isStopCommand,
  sendDingdingSessionNotice
} from './dingding-bridge-notices'
import type { DingdingCredential, DingdingCredentialPatch } from './dingding-credential-store'
import { completeDingdingOwnerPairing, dingdingOwnerStaffId } from './dingding-identity-lookup'
import type { DingdingInboundMessage } from './dingding-message-parse'
import { DingdingPairingCodeBook } from './dingding-pairing-codes'
import type { DingdingRoutedInbound } from './dingding-router'
import type { DingdingStateStore } from './dingding-state-store'
import { downloadDingdingAttachment } from './dingding-attachments'
import {
  formatInboundPromptWithAttachments,
  resolveInboundAttachments
} from '../external-conversations/connector-inbound-attachments'

const NOTICE_COOLDOWN_MS = 60 * 60 * 1_000
const OWNER_PAIRED_TEXT = 'Owner linked. You can message me here anytime.'
const PLACE_ID_MAX_LENGTH = 256

export type DingdingBridgeStateStore = Pick<
  DingdingStateStore,
  'recordSeenPerson' | 'listSeenPeople' | 'saveLink' | 'getLink'
>

/** What a prompt-card callback needs to answer through the shared seam. */
export type DingdingPromptRef = {
  appKey: string
  externalId: string
  promptId: string
}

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
  /** Resolves a callback downloadCode through the host's DingTalk REST client (messageFiles/download). */
  downloadMessageFile?: (appKey: string, robotCode: string, downloadCode: string) => Promise<string>
  fetchFn?: typeof fetch
  now?: () => number
}

export class DingdingBridge {
  private readonly deps: DingdingBridgeDeps
  private readonly now: () => number
  private readonly noticeCooldown = new Map<string, number>()
  /** The last code shown per app, so one live code only produces one `pair <code>` reply. */
  private readonly promptedPairCodes = new Map<string, string>()
  private readonly pairingCodes: DingdingPairingCodeBook

  constructor(deps: DingdingBridgeDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.pairingCodes = new DingdingPairingCodeBook(this.now)
  }

  setPairingCode(appKey: string, code: string): void {
    this.pairingCodes.set(appKey, code)
    this.promptedPairCodes.set(appKey, code.trim())
  }

  getActivePairingCode(appKey: string): string | undefined {
    return this.pairingCodes.getActive(appKey)
  }

  ensurePairingCode(appKey: string): string {
    return this.pairingCodes.ensure(appKey)
  }

  clearPairingCode(appKey: string): void {
    this.pairingCodes.clear(appKey)
    this.promptedPairCodes.delete(appKey)
  }

  clearApp(appKey: string): void {
    const prefix = `${appKey}:`
    this.pairingCodes.clear(appKey)
    this.promptedPairCodes.delete(appKey)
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
      if (this.promptedPairCodes.get(appKey) !== code) {
        this.promptedPairCodes.set(appKey, code)
        await this.deliverNotice(event, `pair ${code}`)
      }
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
      lastMessageId: event.msgId,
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
    const prepared = await this.prepareInboundAttachments(routed, bot)
    const delivery = await deliverLocalMessage(seam, this.deps.host(), key, event.msgId, {
      agent: bot.agent,
      target: { kind: 'bot', botId: bot.id },
      prompt: prepared.text,
      ...(prepared.images.length > 0 ? { images: prepared.images } : {}),
      asker,
      reply: { account: dingdingReplyAccount(event.conversationId) }
    })
    if (delivery.outcome === 'refused') {
      const text = dingdingRefusalText(bot, role, delivery.reason, delivery.failure, now)
      await this.deliverNotice(event, text)
    }
    return delivery
  }

  /**
   * The P1 prompt-card slot: an owner or Who-can-ask member answers a pending prompt and the
   * shared seam settles it (`seam.answer`); anyone else is refused without touching the seam.
   */
  async answerPromptByDingding(
    prompt: DingdingPromptRef,
    optionId: string,
    actorStaffId: string
  ): Promise<boolean> {
    const bot = this.deps
      .getBots()
      .find((candidate) =>
        botDingdingApps(candidate).some((entry) => entry.appKey === prompt.appKey)
      )
    if (!bot) {
      return false
    }
    const ownerStaffId = dingdingOwnerStaffId(bot, prompt.appKey)
    if (!canActOnLocalConversation(bot, 'dingding', prompt.appKey, ownerStaffId, actorStaffId)) {
      return false
    }
    const seam = this.deps.seam()
    if (!seam) {
      return false
    }
    const delivery = await seam.answer(
      this.deps.host(),
      { source: 'dingding', externalId: prompt.externalId },
      prompt.promptId,
      optionId
    )
    return delivery.outcome === 'accepted'
  }

  /** The Stop button on a prompt card: only an authorized actor cancels the conversation's turn. */
  async stopByDingding(appKey: string, externalId: string, actorStaffId: string): Promise<boolean> {
    const bot = this.deps
      .getBots()
      .find((candidate) => botDingdingApps(candidate).some((entry) => entry.appKey === appKey))
    if (!bot) {
      return false
    }
    const ownerStaffId = dingdingOwnerStaffId(bot, appKey)
    if (!canActOnLocalConversation(bot, 'dingding', appKey, ownerStaffId, actorStaffId)) {
      return false
    }
    const seam = this.deps.seam()
    if (!seam) {
      return false
    }
    const delivery = await seam.cancel(
      this.deps.host(),
      { source: 'dingding', externalId },
      `stop_${appKey}_${this.now()}`
    )
    return delivery.outcome === 'accepted'
  }

  /**
   * Downloads picture/file attachments through the shared inbound pipeline (caps, sniffing, store)
   * and returns the prompt enriched with attachment lines. A failed download leaves the text intact
   * and only adds the shared notice; it never fails the message.
   */
  private async prepareInboundAttachments(
    routed: DingdingRoutedInbound,
    bot: Bot
  ): Promise<{ text: string; images: string[] }> {
    const { appKey, app, event } = routed
    const attachments = event.attachments ?? []
    const download = this.deps.downloadMessageFile
    if (attachments.length === 0 || !download) {
      return { text: event.text, images: [] }
    }
    try {
      const resolved = await resolveInboundAttachments(
        {
          listAttachments: () => attachments,
          downloadAttachment: (item, options) =>
            downloadDingdingAttachment(item, options, {
              robotCode: app.robotCode ?? appKey,
              downloadMessageFile: (robotCode, downloadCode) =>
                download(appKey, robotCode, downloadCode),
              ...(this.deps.fetchFn ? { fetchFn: this.deps.fetchFn } : {})
            })
        },
        event,
        {
          agent: bot.agent,
          ensureChat: () => this.deps.host().chat?.ensure()
        }
      )
      if (resolved.notice) {
        await this.deliverNotice(event, resolved.notice)
      }
      return {
        text: formatInboundPromptWithAttachments([event.text], resolved.promptLines),
        images: resolved.inlineImagePaths
      }
    } catch {
      await this.deliverNotice(
        event,
        'Could not download an attachment; please resend it or paste its text.'
      ).catch(() => false)
      return { text: event.text, images: [] }
    }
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
      this.promptedPairCodes.delete(appKey)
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
