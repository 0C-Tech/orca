// Wire helpers for the DingTalk Stream protocol: gateway open request, DataFrame decoding and
// ACK encoding. Kept separate from the socket client so the protocol stays unit-testable.
import {
  DINGDING_API_BASE,
  DINGDING_BOT_MESSAGE_TOPIC,
  DINGDING_CARD_CALLBACK_TOPIC,
  DINGDING_STREAM_CALLBACK_TYPE,
  DINGDING_STREAM_OPEN_PATH
} from '../../shared/connector-bot-dingding-contract'

export type DingdingStreamAppConfig = {
  appKey: string
  appSecret: string
  robotCode?: string
}

export type DingdingStreamFrame = {
  type?: string
  headers?: unknown
  data?: unknown
}

export type DingdingParsedFrame = {
  messageId: string
  messageType: string
  topic: string
  data: string
  isCallback: boolean
}

export type DingdingGatewayOpen =
  | { ok: true; endpoint: string; ticket: string }
  | { ok: false; detail: string; authRejected: boolean }

export type DingdingGatewayOpenOptions = {
  fetchFn?: typeof fetch
  apiBaseUrl?: string
  timeoutMs?: number
}

export function isDingdingRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function headerString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** WebSocket payload to text: ws yields Buffer, Buffer[], ArrayBuffer or a string. */
export function dingdingFrameText(data: unknown): string {
  if (typeof data === 'string') {
    return data
  }
  if (Array.isArray(data)) {
    let out = ''
    for (const chunk of data) {
      out += dingdingFrameText(chunk)
    }
    return out
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data).toString('utf8')
  }
  if (data instanceof Uint8Array) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8')
  }
  return ''
}

/**
 * Decodes one text DataFrame. `messageType` lives in headers (CALLBACK / SYSTEM / EVENT), with
 * `frame.type` accepted as the older spelling.
 */
export function parseDingdingStreamFrame(raw: string): DingdingParsedFrame | null {
  let frame: unknown
  try {
    frame = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isDingdingRecord(frame)) {
    return null
  }
  const headers = isDingdingRecord(frame.headers) ? frame.headers : {}
  const messageId = headerString(headers.messageId)
  const messageType = headerString(headers.messageType) || headerString(frame.type)
  const topic = headerString(headers.topic)
  const data = typeof frame.data === 'string' ? frame.data : dingdingFrameText(frame.data)
  return {
    messageId,
    messageType,
    topic,
    data,
    isCallback:
      isDingdingCallback(messageType, topic) &&
      (topic === DINGDING_BOT_MESSAGE_TOPIC || topic === DINGDING_CARD_CALLBACK_TOPIC)
  }
}

function isDingdingCallback(messageType: string, topic: string): boolean {
  const upper = messageType.toUpperCase()
  return upper === 'CALLBACK' || upper === 'KCALLBACK' || (messageType === '' && topic !== '')
}

/** The kCallback ACK frame: code 200, same messageId; ping echoes its data. */
export function encodeDingdingStreamAck(messageId: string, data = ''): string {
  return JSON.stringify({
    code: 200,
    headers: { messageId, contentType: 'application/json' },
    message: 'OK',
    data
  })
}

/**
 * Opens a Stream gateway connection: POST /v1.0/gateway/connections/open with the app credential
 * and the robot-message subscription. Returns the wss endpoint + ticket or a sanitized failure.
 */
export async function openDingdingStreamGateway(
  config: DingdingStreamAppConfig,
  options: DingdingGatewayOpenOptions = {}
): Promise<DingdingGatewayOpen> {
  const base = (options.apiBaseUrl ?? DINGDING_API_BASE).replace(/\/+$/, '')
  const fetchFn = options.fetchFn ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 15_000)
  timer.unref?.()
  try {
    const response = await fetchFn(`${base}${DINGDING_STREAM_OPEN_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: config.appKey,
        clientSecret: config.appSecret,
        subscriptions: [
          { topic: DINGDING_BOT_MESSAGE_TOPIC, type: DINGDING_STREAM_CALLBACK_TYPE },
          { topic: DINGDING_CARD_CALLBACK_TOPIC, type: DINGDING_STREAM_CALLBACK_TYPE }
        ],
        ua: 'orca-dingding/1'
      }),
      signal: controller.signal
    })
    let body: unknown = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    const record = isDingdingRecord(body) ? body : {}
    if (
      !response.ok ||
      typeof record.endpoint !== 'string' ||
      !record.endpoint ||
      typeof record.ticket !== 'string'
    ) {
      return {
        ok: false,
        detail: `gateway open failed (HTTP ${response.status})`,
        authRejected: response.status === 401 || response.status === 403
      }
    }
    return { ok: true, endpoint: record.endpoint, ticket: record.ticket }
  } catch {
    return { ok: false, detail: 'gateway open request failed', authRejected: false }
  } finally {
    clearTimeout(timer)
  }
}
