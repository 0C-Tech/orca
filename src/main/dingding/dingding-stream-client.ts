// Minimal DingTalk Stream protocol client: opens a gateway WebSocket with the app credential,
// subscribes to the robot-message callback topic, ACKs every callback immediately and reports
// state changes. It deliberately does not reconnect — DingdingStreamManager owns the backoff.
import WebSocket from 'ws'
import type {
  DingdingConnectionState,
  DingdingWsFailureReason
} from '../../shared/connector-bot-dingding-contract'
import { createRoutedWebSocketAgentSelector } from '../network/websocket-proxy-route'
import {
  dingdingFrameText,
  encodeDingdingStreamAck,
  openDingdingStreamGateway,
  parseDingdingStreamFrame,
  type DingdingStreamAppConfig
} from './dingding-stream-protocol'

export type { DingdingStreamAppConfig } from './dingding-stream-protocol'

/** The small WebSocket surface this client uses; tests supply a fake implementation. */
export type DingdingStreamWire = {
  send(data: string): void
  close(): void
  terminate?(): void
  ping?(): void
  on(event: string, listener: (...args: unknown[]) => void): unknown
  off?(event: string, listener: (...args: unknown[]) => void): unknown
}

export type DingdingStreamClientHandlers = {
  onCallback: (topic: string, rawData: string) => void | Promise<void>
  onState: (state: DingdingConnectionState, detail?: string) => void
}

export type DingdingStreamClientOptions = {
  fetchFn?: typeof fetch
  makeSocket?: (url: string) => DingdingStreamWire
  apiBaseUrl?: string
  openTimeoutMs?: number
  handshakeTimeoutMs?: number
  pingIntervalMs?: number
  pingTimeoutMs?: number
}

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000
const DEFAULT_PING_INTERVAL_MS = 30_000
const DEFAULT_PING_TIMEOUT_MS = 10_000

function defaultSocketFactory(): (url: string) => DingdingStreamWire {
  const wsAgentFor = createRoutedWebSocketAgentSelector()
  return (url) =>
    new WebSocket(url, {
      agent: wsAgentFor(url),
      perMessageDeflate: false,
      maxPayload: 4 * 1024 * 1024
    })
}

export class DingdingStreamClient {
  private readonly handlers: DingdingStreamClientHandlers
  private readonly options: DingdingStreamClientOptions
  private readonly makeSocket: (url: string) => DingdingStreamWire
  private socket: DingdingStreamWire | null = null
  private generation = 0
  private closed = false
  private pingTimer: ReturnType<typeof setTimeout> | undefined
  private livenessTimer: ReturnType<typeof setTimeout> | undefined
  private failureReasonValue: DingdingWsFailureReason | undefined

  constructor(
    private readonly config: DingdingStreamAppConfig,
    handlers: DingdingStreamClientHandlers,
    options: DingdingStreamClientOptions = {}
  ) {
    this.handlers = handlers
    this.options = options
    this.makeSocket = options.makeSocket ?? defaultSocketFactory()
  }

  get failureReason(): DingdingWsFailureReason | undefined {
    return this.failureReasonValue
  }

  /** Opens the gateway connection once. Resolves true when the WebSocket is open. */
  async connect(): Promise<boolean> {
    if (this.closed) {
      return false
    }
    const gen = ++this.generation
    this.failureReasonValue = undefined
    this.emit('connecting')

    const gateway = await openDingdingStreamGateway(this.config, {
      ...(this.options.fetchFn ? { fetchFn: this.options.fetchFn } : {}),
      ...(this.options.apiBaseUrl ? { apiBaseUrl: this.options.apiBaseUrl } : {}),
      ...(this.options.openTimeoutMs !== undefined ? { timeoutMs: this.options.openTimeoutMs } : {})
    })
    if (this.closed || gen !== this.generation) {
      return false
    }
    if (!gateway.ok) {
      this.failureReasonValue = gateway.authRejected ? 'auth_error' : 'other'
      this.emit('failed', gateway.detail)
      return false
    }

    let socket: DingdingStreamWire
    try {
      socket = this.makeSocket(`${gateway.endpoint}?ticket=${encodeURIComponent(gateway.ticket)}`)
    } catch {
      this.failureReasonValue = 'other'
      this.emit('failed', 'websocket create failed')
      return false
    }
    this.socket = socket
    socket.on('message', (data: unknown) => this.onFrame(socket, gen, data))
    socket.on('close', () => this.onSocketClosed(socket, gen))
    socket.on('error', () => undefined)
    socket.on('pong', () => this.clearLiveness())

    const opened = await this.awaitSocketOpen(socket)
    if (this.closed || gen !== this.generation || this.socket !== socket) {
      this.discardSocket(socket)
      return false
    }
    if (!opened) {
      this.discardSocket(socket)
      this.failureReasonValue = 'other'
      this.emit('failed', 'websocket handshake failed')
      return false
    }
    this.startHeartbeat(socket, gen)
    this.emit('connected')
    return true
  }

  close(): void {
    this.closed = true
    this.generation += 1
    this.clearTimers()
    const socket = this.socket
    this.socket = null
    this.discardSocket(socket)
  }

  private awaitSocketOpen(socket: DingdingStreamWire): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false
      const timeoutMs = this.options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS
      const timer = setTimeout(() => finish(false), timeoutMs)
      timer.unref?.()
      const finish = (ok: boolean): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        resolve(ok)
      }
      socket.on('open', () => finish(true))
      socket.on('error', () => finish(false))
      socket.on('close', () => finish(false))
    })
  }

  private discardSocket(socket: DingdingStreamWire | null): void {
    if (!socket) {
      return
    }
    try {
      if (socket.terminate) {
        socket.terminate()
      } else {
        socket.close()
      }
    } catch {
      // Best-effort close on a torn-down socket.
    }
  }

  private emit(state: DingdingConnectionState, detail?: string): void {
    this.handlers.onState(state, detail)
  }

  private isActive(socket: DingdingStreamWire, gen: number): boolean {
    return !this.closed && gen === this.generation && this.socket === socket
  }

  private onFrame(socket: DingdingStreamWire, gen: number, data: unknown): void {
    if (!this.isActive(socket, gen)) {
      return
    }
    this.clearLiveness()
    const raw = dingdingFrameText(data)
    if (!raw) {
      return
    }
    const frame = parseDingdingStreamFrame(raw)
    if (!frame) {
      return
    }
    if (frame.isCallback) {
      // ACK first: the business handler runs after the frame was acknowledged.
      this.sendAck(socket, frame.messageId)
      void Promise.resolve()
        .then(() => this.handlers.onCallback(frame.topic, frame.data))
        .catch(() => undefined)
      return
    }
    // SYSTEM frames are acknowledged and never dispatched. A ping echo keeps its data.
    this.sendAck(socket, frame.messageId, frame.topic === 'ping' ? frame.data : '')
  }

  private sendAck(socket: DingdingStreamWire, messageId: string, data = ''): void {
    try {
      socket.send(encodeDingdingStreamAck(messageId, data))
    } catch {
      // A failed write is followed by the socket's close event.
    }
  }

  private onSocketClosed(socket: DingdingStreamWire, gen: number): void {
    if (!this.isActive(socket, gen)) {
      return
    }
    this.socket = null
    this.clearTimers()
    this.emit('reconnecting', 'connection closed')
  }

  private startHeartbeat(socket: DingdingStreamWire, gen: number): void {
    const intervalMs = this.options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS
    const timeoutMs = this.options.pingTimeoutMs ?? DEFAULT_PING_TIMEOUT_MS
    const schedule = (): void => {
      this.pingTimer = setTimeout(() => {
        if (!this.isActive(socket, gen)) {
          return
        }
        try {
          socket.ping?.()
        } catch {
          this.dropConnection(socket, gen, 'ping failed')
          return
        }
        if (this.livenessTimer === undefined) {
          this.livenessTimer = setTimeout(() => {
            this.livenessTimer = undefined
            this.dropConnection(socket, gen, 'ping timeout')
          }, timeoutMs)
          this.livenessTimer.unref?.()
        }
        schedule()
      }, intervalMs)
      this.pingTimer.unref?.()
    }
    schedule()
  }

  private clearLiveness(): void {
    if (this.livenessTimer !== undefined) {
      clearTimeout(this.livenessTimer)
      this.livenessTimer = undefined
    }
  }

  private clearTimers(): void {
    if (this.pingTimer !== undefined) {
      clearTimeout(this.pingTimer)
      this.pingTimer = undefined
    }
    this.clearLiveness()
  }

  private dropConnection(socket: DingdingStreamWire, gen: number, detail: string): void {
    if (!this.isActive(socket, gen)) {
      return
    }
    this.socket = null
    this.clearTimers()
    this.discardSocket(socket)
    this.emit('reconnecting', detail)
  }
}
