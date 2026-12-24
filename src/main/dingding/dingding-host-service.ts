// Host lifecycle coordinator for the local DingTalk connector. Runs on Desktop and paired orca
// serve / orcad. The foundation activates stored credentials and keeps their public status; the
// Stream transport, router and reply drainer are layered on top by the DingTalk connector subitems.
import { join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import {
  DINGDING_CARD_CALLBACK_TOPIC,
  maskDingdingAppKey,
  type ConnectorDingdingAppStatus,
  type DingdingApiErrorRecord,
  type DingdingConnectionState,
  type DingdingWsFailureReason,
  type DingdingWsHistoryEntry
} from '../../shared/connector-bot-dingding-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  defaultDingdingCredentialStorePath,
  DingdingCredentialStore,
  type DingdingCredential,
  type DingdingCredentialPatch
} from './dingding-credential-store'
import { buildDingdingAppStatuses } from './dingding-app-status'
import { DINGDING_MAX_API_ERRORS, DingdingConnectionLog } from './dingding-connection-log'
import { DingdingBridge } from './dingding-bridge'
import type { DingdingFetchJson } from './dingding-http'
import type { DingdingInboundMessage } from './dingding-message-parse'
import { DingdingReplyHost } from './dingding-reply-host'
import { DingdingRouter, type DingdingRoutedInbound } from './dingding-router'
import { DingdingStateStore } from './dingding-state-store'
import { DingdingStreamManager } from './dingding-stream-manager'
import type { DingdingStreamClientOptions } from './dingding-stream-client'
import { dingdingConnectorOn } from './dingding-switch'

/** How many recent connection changes / API errors a status row keeps. */
export const DINGDING_STATUS_HISTORY_LIMIT = DINGDING_MAX_API_ERRORS

export type DingdingHostServiceDeps = {
  userDataPath: string
  getBots: () => readonly Bot[]
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  replyJournal?: () => ConnectorReplyJournal | null
  credentialStore?: DingdingCredentialStore
  isEnabled?: () => boolean
  now?: () => number
  onStateChanged?: () => void
  /** Replaces the built-in admission bridge (Stream tests observe routed messages through it). */
  onAuthorizedMessage?: (routed: DingdingRoutedInbound) => void | Promise<void>
  /** Owner pairing mirrors the owner onto the bot's `dingdingApps[]` entry (the caller owns the store). */
  onOwnerPaired?: (
    botId: string,
    appKey: string,
    ownerStaffId: string,
    ownerName?: string
  ) => Promise<void> | void
  /** Test seam for the notices admission sends (pairing confirmation / turn-away). */
  sendNotice?: (event: DingdingInboundMessage, text: string) => Promise<boolean | void>
  stateStore?: DingdingStateStore
  streamClientOptions?: DingdingStreamClientOptions
  /** Transport for token/robot calls (tests pass a fake; production uses fetch). */
  fetchJson?: DingdingFetchJson
  outboxRetryBaseMs?: number
}

export class DingdingHostService {
  readonly credentialStore: DingdingCredentialStore
  readonly stateStore: DingdingStateStore
  readonly wsManager: DingdingStreamManager
  readonly router: DingdingRouter
  readonly bridge: DingdingBridge
  private readonly deps: DingdingHostServiceDeps
  private readonly replies: DingdingReplyHost
  private readonly isEnabled: () => boolean
  private readonly appsCache = new Map<string, DingdingCredential>()
  private readonly connectionLog = new DingdingConnectionLog()
  private stateLoaded = false
  private started = false
  private closed = false

  constructor(deps: DingdingHostServiceDeps) {
    this.deps = deps
    this.isEnabled = deps.isEnabled ?? dingdingConnectorOn
    this.credentialStore =
      deps.credentialStore ??
      new DingdingCredentialStore(defaultDingdingCredentialStorePath(deps.userDataPath))
    this.stateStore =
      deps.stateStore ?? new DingdingStateStore(join(deps.userDataPath, 'dingding-state.json'))
    this.bridge = new DingdingBridge({
      getBots: deps.getBots,
      stateStore: this.stateStore,
      seam: deps.seam,
      host: deps.host,
      updateAppMetadata: (appKey, patch, expected) =>
        this.updateAppMetadata(appKey, patch, expected),
      ...(deps.onOwnerPaired ? { onOwnerPaired: deps.onOwnerPaired } : {}),
      ...(deps.sendNotice ? { sendNotice: deps.sendNotice } : {}),
      downloadMessageFile: (appKey, robotCode, downloadCode) =>
        this.replies.downloadMessageFile(appKey, robotCode, downloadCode),
      ...(deps.now ? { now: deps.now } : {})
    })
    this.replies = new DingdingReplyHost({
      stateStore: this.stateStore,
      credentialStore: this.credentialStore,
      apps: this.appsCache,
      getBots: deps.getBots,
      seam: deps.seam,
      host: deps.host,
      replyJournal: deps.replyJournal,
      now: deps.now,
      fetchJson: deps.fetchJson,
      retryBaseMs: deps.outboxRetryBaseMs,
      onApiError: (appKey, record) => this.recordApiError(appKey, record),
      answerPrompt: (prompt, optionId, actorStaffId) =>
        this.bridge.answerPromptByDingding(prompt, optionId, actorStaffId),
      stopTurn: (appKey, externalId, actorStaffId) =>
        this.bridge.stopByDingding(appKey, externalId, actorStaffId)
    })
    this.router = new DingdingRouter({
      stateStore: this.stateStore,
      getApp: (appKey) => this.appsCache.get(appKey) ?? null,
      onAuthorizedMessage: async (routed) => {
        if (this.deps.onAuthorizedMessage) {
          await this.deps.onAuthorizedMessage(routed)
          return
        }
        await this.bridge.dispatchInbound(routed)
      },
      onInboundAccepted: (appKey) => this.noteInboundMessage(appKey),
      onCardAction: (appKey, raw) =>
        this.isEnabled() ? this.replies.handleCardAction(appKey, raw) : false,
      ...(deps.now ? { now: deps.now } : {})
    })
    this.wsManager = new DingdingStreamManager({
      isEnabled: this.isEnabled,
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.streamClientOptions ? { clientOptions: deps.streamClientOptions } : {}),
      handlers: {
        onCallback: async (appKey, topic, rawData) => {
          if (topic === DINGDING_CARD_CALLBACK_TOPIC) {
            await this.router.handleCardAction(appKey, rawData)
            return
          }
          await this.router.handleInbound(appKey, rawData)
        },
        onStateChange: (appKey, state) => {
          if (state === 'connected') {
            this.replies.drain(appKey)
          }
          this.deps.onStateChanged?.()
        }
      }
    })
  }

  async start(): Promise<void> {
    if (this.started) {
      return
    }
    this.started = true
    if (this.isEnabled()) {
      if (!this.stateLoaded) {
        this.stateLoaded = true
        await this.stateStore.load()
      }
      await this.syncSavedApps()
      this.replies.startWatching()
    }
  }

  stop(): void {
    this.started = false
    if (!this.closed) {
      this.closed = true
    }
    this.wsManager.stopAll()
    this.replies.stop()
    this.stateStore.close()
    this.connectionLog.clear()
    this.appsCache.clear()
  }

  /** The reply outbox asks every connector host to drain the rows its fill just queued. */
  repliesFilled(): void {
    if (this.isEnabled()) {
      this.replies.repliesFilled()
    }
  }

  /** Loads stored apps and activates those that still belong to a bot on this host. */
  async syncSavedApps(): Promise<void> {
    if (this.closed || !this.isEnabled()) {
      return
    }
    const apps = await this.credentialStore.listApps()
    const validBotIds = new Set(this.deps.getBots().map((bot) => bot.id))
    for (const app of apps) {
      if (validBotIds.has(app.botId)) {
        await this.connectAppWithRetry(app)
      }
    }
  }

  async connectAppWithRetry(credential: DingdingCredential): Promise<boolean> {
    if (!this.isEnabled()) {
      return false
    }
    try {
      return await this.connectApp(credential)
    } catch (error: unknown) {
      console.warn('[dingding] failed to activate app', {
        appKey: maskDingdingAppKey(credential.appKey),
        error: error instanceof Error ? error.name : 'unknown'
      })
      return false
    }
  }

  async connectApp(credential: DingdingCredential): Promise<boolean> {
    if (this.closed || !this.isEnabled()) {
      return false
    }
    this.appsCache.set(credential.appKey, credential)
    if (!this.started) {
      return true
    }
    this.syncStreamApps()
    return this.wsManager.start(credential.appKey)
  }

  /** Re-activates an app after `connectManual` validated and saved its credentials. */
  async ensureConnected(appKey: string): Promise<boolean> {
    if (this.closed || !this.isEnabled()) {
      return false
    }
    const credential = await this.credentialStore.getApp(appKey)
    return credential ? this.connectAppWithRetry(credential) : false
  }

  async disconnectApp(
    appKey: string,
    options: { deleteCredentials?: boolean } = {}
  ): Promise<void> {
    this.appsCache.delete(appKey)
    this.bridge.clearApp(appKey)
    this.replies.clearApp(appKey)
    this.wsManager.syncApps(this.streamApps())
    this.wsManager.stop(appKey)
    if (options.deleteCredentials) {
      await this.credentialStore.deleteApp(appKey)
      this.connectionLog.delete(appKey)
      this.stateStore.purgeApp(appKey)
    }
    this.deps.onStateChanged?.()
  }

  async forgetBot(botId: string): Promise<string[]> {
    const activeIds = [...this.appsCache.values()]
      .filter((entry) => entry.botId === botId)
      .map((entry) => entry.appKey)
    activeIds.forEach((appKey) => this.appsCache.delete(appKey))
    let storedIds: string[] = []
    try {
      storedIds = await this.credentialStore.deleteAppsForBot(botId)
    } finally {
      for (const appKey of new Set([...activeIds, ...storedIds])) {
        this.wsManager.stop(appKey)
        this.connectionLog.delete(appKey)
        this.bridge.clearApp(appKey)
        this.replies.clearApp(appKey)
        this.stateStore.purgeApp(appKey)
      }
      this.wsManager.syncApps(this.streamApps())
      this.deps.onStateChanged?.()
    }
    return [...new Set([...activeIds, ...storedIds])]
  }

  getConnectionState(appKey: string): DingdingConnectionState {
    return this.wsManager.stateOf(appKey)
  }

  getConnectionHistory(appKey: string): DingdingWsHistoryEntry[] {
    return this.wsManager.historyOf(appKey)
  }

  getFailureReason(appKey: string): DingdingWsFailureReason | undefined {
    return this.wsManager.failureReasonOf(appKey)
  }

  /** Records one failed DingTalk API call for the status/diagnostics (never request bodies). */
  recordApiError(appKey: string, error: DingdingApiErrorRecord): void {
    this.connectionLog.recordApiError(appKey, error)
  }

  noteInboundMessage(appKey: string, at?: number): void {
    this.connectionLog.noteInbound(appKey, at ?? this.deps.now?.() ?? Date.now())
  }

  async updateAppMetadata(
    appKey: string,
    patch: DingdingCredentialPatch,
    expected?: (existing: DingdingCredential) => boolean
  ): Promise<DingdingCredential | null> {
    const updated = await this.credentialStore.updateApp(appKey, patch, expected)
    if (updated) {
      const cached = this.appsCache.get(appKey)
      if (cached && (!expected || expected(cached))) {
        this.appsCache.set(appKey, updated)
      }
      this.deps.onStateChanged?.()
    }
    return updated
  }

  async listAppStates(botId?: string): Promise<ConnectorDingdingAppStatus[]> {
    const stored = botId
      ? await this.credentialStore.getAppsForBot(botId)
      : await this.credentialStore.listApps()
    return buildDingdingAppStatuses(stored, {
      connections: this.connectionLog.appConnections,
      ws: this.wsManager,
      pairingCodeOf: (appKey) => this.bridge.ensurePairingCode(appKey)
    })
  }

  private streamApps(): {
    appKey: string
    appSecret: string
    robotCode?: string
  }[] {
    return [...this.appsCache.values()].map((credential) => ({
      appKey: credential.appKey,
      appSecret: credential.appSecret,
      robotCode: credential.robotCode
    }))
  }

  private syncStreamApps(): void {
    this.wsManager.syncApps(this.streamApps())
  }
}
