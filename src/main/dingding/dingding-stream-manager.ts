// One Stream connection per DingTalk app credential, with exponential reconnect backoff capped at
// 60s. The single-connection invariant lives here: a second start for the same appKey joins the
// in-flight attempt, and stop() cancels both the socket and any pending retry.
import type {
  DingdingConnectionState,
  DingdingWsFailureReason,
  DingdingWsHistoryEntry
} from '../../shared/connector-bot-dingding-contract'
import { dingdingConnectorOn } from './dingding-switch'
import {
  DingdingStreamClient,
  type DingdingStreamAppConfig,
  type DingdingStreamClientOptions
} from './dingding-stream-client'

const MAX_HISTORY_ENTRIES = 20
const DEFAULT_BASE_BACKOFF_MS = 1_000
const DEFAULT_MAX_BACKOFF_MS = 60_000

export type DingdingStreamManagerHandlers = {
  onCallback: (appKey: string, topic: string, rawData: string) => void | Promise<void>
  onStateChange?: (appKey: string, state: DingdingConnectionState, detail?: string) => void
}

export type DingdingStreamManagerOptions = {
  handlers: DingdingStreamManagerHandlers
  isEnabled?: () => boolean
  now?: () => number
  clientOptions?: DingdingStreamClientOptions
  baseBackoffMs?: number
  maxBackoffMs?: number
}

type ManagedApp = {
  config: DingdingStreamAppConfig
  client: DingdingStreamClient | null
  state: DingdingConnectionState
  failureReason?: DingdingWsFailureReason
  attempt: number
  timer?: ReturnType<typeof setTimeout>
  history: DingdingWsHistoryEntry[]
  active: boolean
  connecting: boolean
}

export class DingdingStreamManager {
  private readonly apps = new Map<string, ManagedApp>()
  private readonly handlers: DingdingStreamManagerHandlers
  private readonly isEnabled: () => boolean
  private readonly now: () => number
  private readonly clientOptions: DingdingStreamClientOptions
  private readonly baseBackoffMs: number
  private readonly maxBackoffMs: number

  constructor(options: DingdingStreamManagerOptions) {
    this.handlers = options.handlers
    this.isEnabled = options.isEnabled ?? dingdingConnectorOn
    this.now = options.now ?? Date.now
    this.clientOptions = options.clientOptions ?? {}
    this.baseBackoffMs = options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS
    this.maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS
  }

  /** Adds/removes credentials; removed apps are stopped, existing connections keep running. */
  syncApps(apps: readonly DingdingStreamAppConfig[]): void {
    const wanted = new Map(apps.map((app) => [app.appKey, app]))
    for (const appKey of this.apps.keys()) {
      if (!wanted.has(appKey)) {
        this.stop(appKey)
      }
    }
    for (const [appKey, config] of wanted) {
      const existing = this.apps.get(appKey)
      if (existing) {
        existing.config = config
      } else {
        this.apps.set(appKey, {
          config,
          client: null,
          state: 'disconnected',
          attempt: 0,
          history: [],
          active: false,
          connecting: false
        })
      }
    }
  }

  /**
   * Starts (or joins) the single connection for an app. Re-entrant calls never open a second
   * socket: an in-flight attempt or an existing client is returned as-is.
   */
  start(appKey: string): boolean {
    const managed = this.apps.get(appKey)
    if (!managed) {
      return false
    }
    if (!this.isEnabled()) {
      this.stop(appKey)
      return false
    }
    managed.active = true
    if (managed.client || managed.connecting || managed.timer) {
      return true
    }
    void this.attempt(appKey)
    return true
  }

  stop(appKey: string): void {
    const managed = this.apps.get(appKey)
    if (!managed) {
      return
    }
    managed.active = false
    if (managed.timer) {
      clearTimeout(managed.timer)
      managed.timer = undefined
    }
    const client = managed.client
    managed.client = null
    managed.attempt = 0
    managed.failureReason = undefined
    if (client) {
      try {
        client.close()
      } catch {
        // Best-effort close on a torn-down client.
      }
    }
    if (managed.state !== 'disconnected') {
      this.recordState(managed, appKey, 'disconnected')
      this.handlers.onStateChange?.(appKey, 'disconnected')
    }
  }

  stopAll(): void {
    for (const appKey of this.apps.keys()) {
      this.stop(appKey)
    }
  }

  stateOf(appKey: string): DingdingConnectionState {
    return this.apps.get(appKey)?.state ?? 'disconnected'
  }

  historyOf(appKey: string): DingdingWsHistoryEntry[] {
    return [...(this.apps.get(appKey)?.history ?? [])]
  }

  failureReasonOf(appKey: string): DingdingWsFailureReason | undefined {
    const managed = this.apps.get(appKey)
    return managed?.state === 'failed' ? managed.failureReason : undefined
  }

  private async attempt(appKey: string): Promise<void> {
    const managed = this.apps.get(appKey)
    if (!managed || managed.connecting || managed.client || !managed.active) {
      return
    }
    if (!this.isEnabled()) {
      this.stop(appKey)
      return
    }
    managed.connecting = true
    let client: DingdingStreamClient | null = null
    try {
      client = new DingdingStreamClient(
        managed.config,
        {
          onCallback: (topic, rawData) => this.handlers.onCallback(appKey, topic, rawData),
          onState: (state, detail) => this.handleClientState(appKey, client!, state, detail)
        },
        this.clientOptions
      )
      managed.client = client
      await client.connect()
    } catch {
      if (this.apps.get(appKey) === managed && managed.client === client) {
        managed.client = null
        try {
          client?.close()
        } catch {
          // Best-effort close on a torn-down client.
        }
        this.recordState(managed, appKey, 'failed', 'stream client error', 'other')
        this.handlers.onStateChange?.(appKey, 'failed', 'stream client error')
        this.scheduleReconnect(appKey)
      }
    } finally {
      managed.connecting = false
      if (
        this.apps.get(appKey) === managed &&
        managed.active &&
        !managed.client &&
        !managed.timer &&
        this.isEnabled()
      ) {
        void this.attempt(appKey)
      }
    }
  }

  private handleClientState(
    appKey: string,
    client: DingdingStreamClient,
    state: DingdingConnectionState,
    detail?: string
  ): void {
    const managed = this.apps.get(appKey)
    if (!managed || managed.client !== client) {
      return
    }
    if (state === 'connected') {
      managed.attempt = 0
    }
    this.recordState(
      managed,
      appKey,
      state,
      detail,
      state === 'failed' ? (client.failureReason ?? 'other') : undefined
    )
    this.handlers.onStateChange?.(appKey, state, detail)
    if (state === 'failed' || state === 'reconnecting') {
      managed.client = null
      try {
        client.close()
      } catch {
        // Best-effort close on a torn-down client.
      }
      this.scheduleReconnect(appKey)
    }
  }

  private recordState(
    managed: ManagedApp,
    _appKey: string,
    state: DingdingConnectionState,
    detail?: string,
    failureReason?: DingdingWsFailureReason
  ): void {
    managed.state = state
    if (state === 'failed') {
      managed.failureReason = failureReason ?? 'other'
    } else if (state !== 'reconnecting') {
      managed.failureReason = undefined
    }
    managed.history.push({
      at: this.now(),
      state,
      ...(detail ? { detail } : {})
    })
    if (managed.history.length > MAX_HISTORY_ENTRIES) {
      managed.history.splice(0, managed.history.length - MAX_HISTORY_ENTRIES)
    }
  }

  private scheduleReconnect(appKey: string): void {
    const managed = this.apps.get(appKey)
    if (!managed || !managed.active || managed.timer || !this.isEnabled()) {
      return
    }
    const delayMs = Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** managed.attempt)
    managed.attempt += 1
    managed.timer = setTimeout(() => {
      managed.timer = undefined
      if (this.apps.get(appKey) !== managed || !managed.active) {
        return
      }
      if (!this.isEnabled()) {
        this.stop(appKey)
        return
      }
      void this.attempt(appKey)
    }, delayMs)
    managed.timer.unref?.()
  }
}
