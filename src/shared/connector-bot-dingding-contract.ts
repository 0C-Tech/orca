// Shared contract for the local DingTalk (钉钉) connector: values an app's credentials are validated
// against, the RPC result/status shapes the host answers with, and the constants every DingTalk call
// shares. Follows connector-bot-lark-contract.ts; no secret ever appears in a status.
import * as z from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'

/** Host RPC error returned while the connector is switched off (same shape as BOT_LARK_OFF). */
export const BOT_DINGDING_OFF = 'dingding_off'

/** DingTalk OpenAPI base (token, Stream gateway, active robot messages). */
export const DINGDING_API_BASE = 'https://api.dingtalk.com'

/** The robot message topic a Stream connection subscribes to. */
export const DINGDING_BOT_MESSAGE_TOPIC = '/v1.0/im/bot/messages/get'

/** The interactive-card callback topic a Stream connection subscribes to for button taps. */
export const DINGDING_CARD_CALLBACK_TOPIC = '/v1.0/card/instances/callback'

/** Console-built prompt-card template; an empty id leaves cards off (text only). */
export const DINGDING_PROMPT_CARD_TEMPLATE_ID = ''

/** Console-built per-turn streaming status card template; empty leaves status cards off. */
export const DINGDING_STATUS_CARD_TEMPLATE_ID = ''

/** The cardParamMap/stream key a status card renders; the console template binds it. */
export const DINGDING_STATUS_CARD_CONTENT_KEY = 'content'

/** The textEmotion vocabulary DingTalk's robot emotion API accepts for a custom text reaction. */
export const DINGDING_THINKING_EMOTION = '🤔Thinking'

/** Exchange an app's AppKey/AppSecret for an access token. */
export const DINGDING_TOKEN_PATH = '/v1.0/oauth2/accessToken'

/** Open a Stream WebSocket connection with an app's clientId/clientSecret. */
export const DINGDING_STREAM_OPEN_PATH = '/v1.0/gateway/connections/open'

/**
 * Subscription type the Stream gateway requires to deliver robot callbacks. The gateway accepts
 * `kCallback` too but never routes robot messages to it; DingTalk's own SDKs send `CALLBACK`.
 */
export const DINGDING_STREAM_CALLBACK_TYPE = 'CALLBACK'

/** Fields are bounded, but not pattern-checked: DingTalk has changed key formats before. */
export const DINGDING_APP_KEY_MAX_LENGTH = 256
export const DINGDING_ROBOT_CODE_MAX_LENGTH = 256

export const DingdingAppKeySchema = lazyZodSchema(() =>
  z.string().trim().min(1).max(DINGDING_APP_KEY_MAX_LENGTH)
)

/** Absent means the AppKey itself (DingTalk's robotCode default for an internal app robot). */
export const DingdingRobotCodeSchema = lazyZodSchema(() =>
  z.string().trim().min(1).max(DINGDING_ROBOT_CODE_MAX_LENGTH)
)

export const DINGDING_CONNECTION_STATES = [
  'connecting',
  'connected',
  'reconnecting',
  'disconnected',
  'failed'
] as const
export type DingdingConnectionState = (typeof DINGDING_CONNECTION_STATES)[number]
export const DingdingConnectionStateSchema = lazyZodSchema(() => z.enum(DINGDING_CONNECTION_STATES))

export type DingdingWsFailureReason = 'auth_error' | 'other'

export type DingdingWsHistoryEntry = {
  at: number
  state: DingdingConnectionState
  detail?: string
}

/** One failed DingTalk API call, already stripped of secrets and message bodies. */
export type DingdingApiErrorRecord = {
  at: number
  path: string
  httpStatus: number
  code: string
  message?: string
}

/** Every RPC that talks to the local DingTalk host answers with this shape (mirrors lark). */
export type ConnectorDingdingResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; code?: string }

/** What a save may carry; never the AppSecret. */
export type ConnectorDingdingAppStatus = {
  appKey: string
  robotCode: string
  botId: string
  appName?: string
  botName?: string
  tenantName?: string
  ownerStaffId?: string
  ownerName?: string
  wsState: DingdingConnectionState
  wsFailureReason?: DingdingWsFailureReason
  wsHistory: DingdingWsHistoryEntry[]
  apiErrors: DingdingApiErrorRecord[]
  pairingCode?: string
  lastInboundMessageAt?: number
}

export type ConnectorDingdingState = {
  apps: ConnectorDingdingAppStatus[]
}

/** One sender a DingTalk app has already heard from (staffId is the Who-can-ask member id). */
export type ConnectorDingdingPerson = {
  staffId: string
  name: string
}

/** What `bots.dingding.people` answers: senders seen by this app, never a contacts sync. */
export type ConnectorDingdingPeopleResult = {
  people: ConnectorDingdingPerson[]
}

/** The redacted diagnostics JSON the settings page downloads. */
export type ConnectorDingdingDiagnosticsResult = { json: string }

/** Never log or show an AppKey whole; keep the first and last four characters. */
export function maskDingdingAppKey(appKey: string): string {
  const value = String(appKey ?? '').trim()
  return value.length > 8 ? `${value.slice(0, 4)}****${value.slice(-4)}` : 'ding_****'
}
