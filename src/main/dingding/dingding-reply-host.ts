// Reply-delivery coordinator for the DingTalk host: understands access tokens, the REST client per
// app, the shared-outbox drainer and the seam watch, so the host service only delegates to it.
import type { DingdingApiErrorRecord } from '../../shared/connector-bot-dingding-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { enqueueLocalTurnReply } from '../external-conversations/local-connector-replies'
import { rewatchLocal } from '../external-conversations/external-conversation-watch-audiences'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { botDingdingApps, type Bot } from '../../shared/bot-types'
import { DINGDING_PROMPT_CARD_TEMPLATE_ID } from '../../shared/connector-bot-dingding-contract'
import { canActOnLocalConversation } from '../external-conversations/local-connector-admission'
import { DingdingAccessTokenCache } from './dingding-access-token'
import { dingdingReplyAccount } from './dingding-addressing'
import type { DingdingPromptRef } from './dingding-bridge'
import { parseDingdingCardAction } from './dingding-cards'
import type { DingdingCredential, DingdingCredentialStore } from './dingding-credential-store'
import type { DingdingFetchJson } from './dingding-http'
import { dingdingOwnerStaffId } from './dingding-identity-lookup'
import { DingdingPromptCards } from './dingding-prompt-cards'
import { DingdingReactions } from './dingding-reactions'
import { DingdingReplyDrainer } from './dingding-reply-drainer'
import { DingdingRestClient } from './dingding-rest-client'
import { DingdingStatusCards } from './dingding-status-cards'
import type { DingdingStateStore } from './dingding-state-store'

export type DingdingReplyHostDeps = {
  stateStore: DingdingStateStore
  credentialStore: Pick<DingdingCredentialStore, 'getApp'>
  apps: Map<string, DingdingCredential>
  getBots: () => readonly Bot[]
  replyJournal?: (() => ConnectorReplyJournal | null) | undefined
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  now?: (() => number) | undefined
  fetchJson?: DingdingFetchJson | undefined
  retryBaseMs?: number | undefined
  onApiError: (appKey: string, record: DingdingApiErrorRecord) => void
  /** Answers a prompt through the admission bridge (owner / Who-can-ask only). */
  answerPrompt?: (
    prompt: DingdingPromptRef,
    optionId: string,
    actorStaffId: string
  ) => Promise<boolean>
  /** Stops the turn of a conversation through the admission bridge. */
  stopTurn?: (appKey: string, externalId: string, actorStaffId: string) => Promise<boolean>
  promptCardTemplateId?: string
  statusCardTemplateId?: string
}

export class DingdingReplyHost {
  private readonly deps: DingdingReplyHostDeps
  private readonly replyJournal: () => ConnectorReplyJournal | null
  private readonly accessTokens: DingdingAccessTokenCache
  private readonly drainer: DingdingReplyDrainer
  private readonly restClients = new Map<string, DingdingRestClient>()
  private readonly prompts: DingdingPromptCards
  private readonly reactions: DingdingReactions
  private readonly statusCards: DingdingStatusCards
  private unwatchSeam: (() => void) | null = null

  constructor(deps: DingdingReplyHostDeps) {
    this.deps = deps
    this.replyJournal =
      deps.replyJournal ??
      (() => getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null)
    this.accessTokens = new DingdingAccessTokenCache({
      getAppSecret: async (appKey) =>
        (await deps.credentialStore.getApp(appKey))?.appSecret ?? null,
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.fetchJson ? { fetchJson: deps.fetchJson } : {})
    })
    this.drainer = new DingdingReplyDrainer({
      stateStore: deps.stateStore,
      getClient: (appKey) => this.getRestClient(appKey),
      listAppKeys: () => [...deps.apps.keys()],
      replyJournal: () => this.replyJournal(),
      getBotNameForApp: (appKey) => botNameFor(deps, appKey),
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.retryBaseMs !== undefined ? { retryBaseMs: deps.retryBaseMs } : {})
    })
    this.prompts = new DingdingPromptCards({
      stateStore: deps.stateStore,
      restClientFor: (appKey) => this.getRestClient(appKey),
      listAppKeys: () => [...deps.apps.keys()],
      templateId: deps.promptCardTemplateId ?? DINGDING_PROMPT_CARD_TEMPLATE_ID
    })
    this.reactions = new DingdingReactions({
      restClientFor: (appKey) => this.getRestClient(appKey)
    })
    this.statusCards = new DingdingStatusCards({
      stateStore: deps.stateStore,
      restClientFor: (appKey) => this.getRestClient(appKey),
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.statusCardTemplateId ? { templateId: deps.statusCardTemplateId } : {})
    })
  }

  private appKeyForExternalId(externalId: string): string | undefined {
    for (const appKey of this.deps.apps.keys()) {
      if (this.deps.stateStore.getLink(appKey, externalId)) {
        return appKey
      }
    }
    return undefined
  }

  /**
   * A prompt-card or status-card button tap: only an owner / Who-can-ask member is allowed, a
   * forged or expired outTrackId is ignored with no side effects, and an accepted answer goes
   * through the shared seam.
   */
  async handleCardAction(appKey: string, raw: unknown): Promise<boolean> {
    const action = parseDingdingCardAction(raw)
    if (!action) {
      return false
    }
    const bot = this.deps
      .getBots()
      .find((candidate) => botDingdingApps(candidate).some((entry) => entry.appKey === appKey))
    if (!bot) {
      return false
    }
    const ownerStaffId = dingdingOwnerStaffId(bot, appKey, this.deps.apps.get(appKey))
    if (!canActOnLocalConversation(bot, 'dingding', appKey, ownerStaffId, action.actorStaffId)) {
      return false
    }
    if (action.action === 'stop') {
      const pending = this.deps.stateStore.getPendingCard(action.outTrackId)
      const externalId =
        pending && pending.appKey === appKey
          ? pending.externalId
          : this.statusCards.externalIdOfStop(appKey, action.outTrackId)
      if (!externalId) {
        return false
      }
      return this.deps.stopTurn
        ? await this.deps.stopTurn(appKey, externalId, action.actorStaffId)
        : false
    }
    const pending = this.deps.stateStore.getPendingCard(action.outTrackId)
    if (!pending || pending.appKey !== appKey || !action.optionId) {
      return false
    }
    const card = this.prompts.find(action.outTrackId)
    if (card && !card.options.some((option) => option.id === action.optionId)) {
      return false
    }
    const accepted = this.deps.answerPrompt
      ? await this.deps.answerPrompt(
          { appKey, externalId: pending.externalId, promptId: pending.promptId },
          action.optionId,
          action.actorStaffId
        )
      : false
    if (!accepted) {
      return false
    }
    this.deps.stateStore.removePendingCard(action.outTrackId)
    if (card) {
      const label = card.options.find((option) => option.id === action.optionId)?.label
      await this.prompts.settleCard(card, {
        kind: 'answered',
        ...(label ? { answeredWith: label } : {})
      })
    }
    return true
  }

  /** The shared outbox just filled rows: drain them now and keep watching for turn ends. */
  repliesFilled(): void {
    this.startWatching()
    void this.drainer.drain()
  }

  drain(appKey?: string): void {
    void this.drainer.drain(appKey)
  }

  startWatching(): void {
    if (this.unwatchSeam) {
      return
    }
    const seam = this.deps.seam()
    if (!seam) {
      return
    }
    this.unwatchSeam = rewatchLocal(seam, this.deps.host(), null, (event) => {
      void this.handleSeamEvent(event).catch((error: unknown) =>
        console.warn('[dingding] seam event error', error)
      )
    })
  }

  clearApp(appKey: string): void {
    this.drainer.clearApp(appKey)
    this.reactions.clearApp(appKey)
    this.statusCards.clearApp(appKey)
    void this.prompts.clearApp(appKey).catch(() => undefined)
    this.restClients.delete(appKey)
    this.accessTokens.invalidate(appKey)
  }

  stop(): void {
    this.unwatchSeam?.()
    this.unwatchSeam = null
    this.drainer.stop()
    this.reactions.clear()
    this.statusCards.clear()
    this.prompts.clear()
    this.accessTokens.clear()
    this.restClients.clear()
  }

  /** Attachment downloads share this host's per-app REST client (token cache + error recording). */
  downloadMessageFile(appKey: string, robotCode: string, downloadCode: string): Promise<string> {
    const client = this.getRestClient(appKey)
    if (!client) {
      throw new Error('dingding_app_not_connected')
    }
    return client.downloadMessageFile(robotCode, downloadCode)
  }

  private getRestClient(appKey: string): DingdingRestClient | null {
    if (!this.deps.apps.has(appKey)) {
      return null
    }
    let client = this.restClients.get(appKey)
    if (!client) {
      client = new DingdingRestClient({
        appKey,
        tokenCache: this.accessTokens,
        ...(this.deps.fetchJson ? { fetchJson: this.deps.fetchJson } : {}),
        ...(this.deps.now ? { now: this.deps.now } : {}),
        onApiError: (record) => this.deps.onApiError(appKey, record)
      })
      this.restClients.set(appKey, client)
    }
    return client
  }

  /** Routes seam events to the P1 surfaces: prompt cards, the Thinking reaction and status card. */
  private async handleSeamEvent(event: ConversationEvent | ConversationSnapshot): Promise<void> {
    if (event.kind === 'snapshot' || event.conversation.source !== 'dingding') {
      return
    }
    const externalId = event.conversation.externalId
    const appKey = this.appKeyForExternalId(externalId)
    if (appKey) {
      if (event.kind === 'prompt') {
        await this.prompts.handle(event).catch(() => false)
        return
      }
      if (event.kind === 'turn-started') {
        const link = this.deps.stateStore.getLink(appKey, externalId)
        if (event.deliveryId && link?.lastMessageId) {
          await this.reactions.reply(appKey, externalId, {
            robotCode: link.robotCode,
            openMessageId: link.lastMessageId,
            openConversationId: externalId
          })
        }
        await this.statusCards.start(appKey, externalId, event.at, botNameFor(this.deps, appKey))
        return
      }
      if (event.kind === 'activity') {
        await this.statusCards.update(appKey, externalId, event.text ?? 'Working…')
        return
      }
    }
    if (event.kind !== 'turn-ended') {
      return
    }
    if (appKey) {
      await this.prompts.handle(event).catch(() => false)
      await this.reactions.recall(appKey, externalId)
      await this.statusCards.end(appKey, externalId, event.lastAssistantMessage)
    }
    const journal = this.replyJournal()
    if (journal) {
      await enqueueLocalTurnReply(
        journal,
        dingdingReplyAccount(event.conversation.externalId),
        event
      ).catch(() => false)
    }
    await this.drainer.drain()
  }
}

function botNameFor(deps: DingdingReplyHostDeps, appKey: string): string {
  const app = deps.apps.get(appKey)
  const bot = deps.getBots().find((candidate) => candidate.id === app?.botId)
  return bot?.name ?? app?.botName ?? '0tan'
}
