// Host lifecycle coordinator for the local DingTalk connector. Runs on Desktop and paired orca
// serve / orcad. The foundation activates stored credentials and keeps their public status; the
// Stream transport, router and reply drainer are layered on top by the DingTalk connector subitems.
import type { Bot } from '../../shared/bot-types'
import {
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
import { dingdingConnectorOn } from './dingding-switch'

/** How many recent connection changes / API errors a status row keeps. */
export const DINGDING_STATUS_HISTORY_LIMIT = 20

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
}

type AppConnection = {
  wsState: DingdingConnectionState
  wsFailureReason?: DingdingWsFailureReason
  wsHistory: DingdingWsHistoryEntry[]
  apiErrors: DingdingApiErrorRecord[]
  lastInboundMessageAt?: number
}

export class DingdingHostService {
  readonly credentialStore: DingdingCredentialStore
  private readonly deps: DingdingHostServiceDeps
  private readonly isEnabled: () => boolean
  private readonly appsCache = new Map<string, DingdingCredential>()
  private readonly connections = new Map<string, AppConnection>()
  private started = false
  private closed = false

  constructor(deps: DingdingHostServiceDeps) {
    this.deps = deps
    this.isEnabled = deps.isEnabled ?? dingdingConnectorOn
    this.credentialStore =
      deps.credentialStore ??
      new DingdingCredentialStore(defaultDingdingCredentialStorePath(deps.userDataPath))
  }

  async start(): Promise<void> {
    if (this.started) {
      return
    }
    this.started = true
    if (this.isEnabled()) {
      await this.syncSavedApps()
    }
  }

  stop(): void {
    this.started = false
    if (!this.closed) {
      this.closed = true
    }
    this.connections.clear()
    this.appsCache.clear()
  }

  /** The reply outbox asks every connector host to drain; the DingTalk drainer is layered later. */
  repliesFilled(): void {
    if (!this.isEnabled()) {
      return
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
    return true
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
    this.recordConnectionState(appKey, 'disconnected')
    if (options.deleteCredentials) {
      await this.credentialStore.deleteApp(appKey)
      this.connections.delete(appKey)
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
        this.connections.delete(appKey)
      }
      this.deps.onStateChanged?.()
    }
    return [...new Set([...activeIds, ...storedIds])]
  }

  getConnectionState(appKey: string): DingdingConnectionState {
    return this.connections.get(appKey)?.wsState ?? 'disconnected'
  }

  getConnectionHistory(appKey: string): DingdingWsHistoryEntry[] {
    return this.connections.get(appKey)?.wsHistory ?? []
  }

  getFailureReason(appKey: string): DingdingWsFailureReason | undefined {
    return this.connections.get(appKey)?.wsFailureReason
  }

  /** Records one connection state change (kept newest-last, capped at 20). */
  recordConnectionState(
    appKey: string,
    state: DingdingConnectionState,
    detail?: string,
    failureReason?: DingdingWsFailureReason
  ): void {
    const existing = this.connectionOf(appKey)
    existing.wsState = state
    if (failureReason) {
      existing.wsFailureReason = failureReason
    } else if (state !== 'failed') {
      delete existing.wsFailureReason
    }
    existing.wsHistory.push({
      at: this.deps.now?.() ?? Date.now(),
      state,
      ...(detail ? { detail } : {})
    })
    if (existing.wsHistory.length > DINGDING_STATUS_HISTORY_LIMIT) {
      existing.wsHistory.splice(0, existing.wsHistory.length - DINGDING_STATUS_HISTORY_LIMIT)
    }
  }

  /** Records one failed DingTalk API call for the status/diagnostics (never request bodies). */
  recordApiError(appKey: string, error: DingdingApiErrorRecord): void {
    const existing = this.connectionOf(appKey)
    existing.apiErrors.push(error)
    if (existing.apiErrors.length > DINGDING_STATUS_HISTORY_LIMIT) {
      existing.apiErrors.splice(0, existing.apiErrors.length - DINGDING_STATUS_HISTORY_LIMIT)
    }
  }

  noteInboundMessage(appKey: string, at?: number): void {
    this.connectionOf(appKey).lastInboundMessageAt = at ?? this.deps.now?.() ?? Date.now()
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
    return stored.map(
      ({ appSecret: _secret, updatedAt: _updatedAt, installationId: _id, ...meta }) => {
        const connection = this.connections.get(meta.appKey)
        return {
          ...meta,
          wsState: connection?.wsState ?? 'disconnected',
          ...(connection?.wsFailureReason ? { wsFailureReason: connection.wsFailureReason } : {}),
          wsHistory: connection?.wsHistory ?? [],
          apiErrors: connection?.apiErrors ?? [],
          ...(connection?.lastInboundMessageAt !== undefined
            ? { lastInboundMessageAt: connection.lastInboundMessageAt }
            : {})
        }
      }
    )
  }

  private connectionOf(appKey: string): AppConnection {
    let existing = this.connections.get(appKey)
    if (!existing) {
      existing = { wsState: 'disconnected', wsHistory: [], apiErrors: [] }
      this.connections.set(appKey, existing)
    }
    return existing
  }
}
