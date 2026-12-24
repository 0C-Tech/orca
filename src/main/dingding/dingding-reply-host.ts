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
import type { Bot } from '../../shared/bot-types'
import { DingdingAccessTokenCache } from './dingding-access-token'
import { dingdingReplyAccount } from './dingding-addressing'
import type { DingdingCredential, DingdingCredentialStore } from './dingding-credential-store'
import type { DingdingFetchJson } from './dingding-http'
import { DingdingReplyDrainer } from './dingding-reply-drainer'
import { DingdingRestClient } from './dingding-rest-client'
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
}

export class DingdingReplyHost {
  private readonly deps: DingdingReplyHostDeps
  private readonly replyJournal: () => ConnectorReplyJournal | null
  private readonly accessTokens: DingdingAccessTokenCache
  private readonly drainer: DingdingReplyDrainer
  private readonly restClients = new Map<string, DingdingRestClient>()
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
    this.restClients.delete(appKey)
    this.accessTokens.invalidate(appKey)
  }

  stop(): void {
    this.unwatchSeam?.()
    this.unwatchSeam = null
    this.drainer.stop()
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

  /** A seam turn-ended is queued into the shared outbox when it is a conversation-owned answer. */
  private async handleSeamEvent(event: ConversationEvent | ConversationSnapshot): Promise<void> {
    if (event.kind === 'snapshot' || event.conversation.source !== 'dingding') {
      return
    }
    if (event.kind !== 'turn-ended') {
      return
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
