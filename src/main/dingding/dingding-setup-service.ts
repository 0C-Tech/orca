// Host-side setup helpers for the local DingTalk connector RPCs: verify an AppKey/AppSecret with
// DingTalk, then save the app locally and attach it to its bot record.
import type { Bot } from '../../shared/bot-types'
import { botDingdingApps } from '../../shared/bot-types'
import {
  DINGDING_API_BASE,
  DINGDING_BOT_MESSAGE_TOPIC,
  DINGDING_CARD_CALLBACK_TOPIC,
  DINGDING_STREAM_CALLBACK_TYPE,
  DINGDING_STREAM_OPEN_PATH,
  DINGDING_TOKEN_PATH,
  type ConnectorDingdingAppStatus,
  type ConnectorDingdingResult
} from '../../shared/connector-bot-dingding-contract'
import type { DingdingCredentialInput } from './dingding-credential-store'
import type { DingdingHostService } from './dingding-host-service'

/** What `bots.dingding.connectManual` accepts (parsed by the shared RPC params schema). */
export type DingdingConnectManualParams = {
  botId: string
  appKey: string
  appSecret: string
  robotCode?: string
  appName?: string
  replaceAppKey?: string
}

export type UpdateDingdingBotRecord = (
  botId: string,
  updater: (saved: Bot) => { dingdingApps: NonNullable<Bot['dingdingApps']> }
) => Promise<unknown>

export type DingdingCredentialRecovery = {
  overwriteAndStart: (cred: DingdingCredentialInput) => Promise<DingdingHostService>
}

export type DingdingVerificationOptions = {
  fetchFn?: typeof fetch
  apiBaseUrl?: string
  timeoutMs?: number
}

const ok = <T>(value: T): ConnectorDingdingResult<T> => ({ ok: true, value })
const fail = <T>(error: string, code?: string): ConnectorDingdingResult<T> =>
  code ? { ok: false, error, code } : { ok: false, error }

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

/** Error text must never carry the app secret, even if the service echoed it back. */
function redactSecret(text: string, secret: string): string {
  return secret ? text.split(secret).join('***') : text
}

function errorFromResponse(
  httpStatus: number,
  body: unknown,
  secret: string
): { code: string; error: string } {
  const record = asRecord(body)
  const rawCode =
    typeof record?.code === 'string' && record.code
      ? record.code
      : typeof record?.errcode === 'number' && record.errcode !== 0
        ? String(record.errcode)
        : ''
  const rawMessage =
    typeof record?.message === 'string'
      ? record.message
      : typeof record?.errmsg === 'string'
        ? record.errmsg
        : ''
  const code = redactSecret(rawCode || `http_${httpStatus}`, secret)
  const message = redactSecret(rawMessage, secret)
  return { code, error: message ? `${code}: ${message}` : code }
}

const REQUEST_TIMEOUT_MS = 15_000

async function postDingdingJson(
  fetchFn: typeof fetch,
  url: string,
  payload: unknown,
  timeoutMs: number
): Promise<{ response: Response; body: unknown }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    })
    let body: unknown = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    return { response, body }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Checks AppKey/AppSecret with DingTalk: first the access-token endpoint, then the Stream gateway
 * open endpoint with the robot message subscription. Never returns the secret or request body;
 * a failure keeps DingTalk's own code/message (redacted of the secret).
 */
export async function verifyDingdingCredentials(
  input: { appKey: string; appSecret: string },
  options: DingdingVerificationOptions = {}
): Promise<ConnectorDingdingResult<true>> {
  const base = (options.apiBaseUrl ?? DINGDING_API_BASE).replace(/\/+$/, '')
  const fetchFn = options.fetchFn ?? fetch
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS
  const { appKey, appSecret } = input

  let tokenReply: { response: Response; body: unknown }
  try {
    tokenReply = await postDingdingJson(
      fetchFn,
      `${base}${DINGDING_TOKEN_PATH}`,
      { appKey, appSecret },
      timeoutMs
    )
  } catch {
    return fail('request_failed', 'request_failed')
  }
  const tokenRecord = asRecord(tokenReply.body)
  if (!tokenReply.response.ok || typeof tokenRecord?.accessToken !== 'string') {
    const { code, error } = errorFromResponse(
      tokenReply.response.status,
      tokenReply.body,
      appSecret
    )
    return fail(error, code)
  }

  let gatewayReply: { response: Response; body: unknown }
  try {
    gatewayReply = await postDingdingJson(
      fetchFn,
      `${base}${DINGDING_STREAM_OPEN_PATH}`,
      {
        clientId: appKey,
        clientSecret: appSecret,
        subscriptions: [
          { topic: DINGDING_BOT_MESSAGE_TOPIC, type: DINGDING_STREAM_CALLBACK_TYPE },
          { topic: DINGDING_CARD_CALLBACK_TOPIC, type: DINGDING_STREAM_CALLBACK_TYPE }
        ],
        ua: 'orca-dingding/1'
      },
      timeoutMs
    )
  } catch {
    return fail('request_failed', 'request_failed')
  }
  const gatewayRecord = asRecord(gatewayReply.body)
  if (
    !gatewayReply.response.ok ||
    typeof gatewayRecord?.endpoint !== 'string' ||
    !gatewayRecord.endpoint
  ) {
    const { code, error } = errorFromResponse(
      gatewayReply.response.status,
      gatewayReply.body,
      appSecret
    )
    return fail(error, code)
  }

  return ok(true)
}

/**
 * Validates AppKey/AppSecret(/robotCode), stores the app in the host's encrypted credential store,
 * records its zero-secret summary on the bot (`dingdingApps[]`) and asks the host to (re)connect it.
 */
export async function connectDingdingManual(
  initialHost: DingdingHostService | null,
  params: DingdingConnectManualParams,
  context: {
    getBots: () => readonly Bot[]
    updateBot: UpdateDingdingBotRecord
    fetchFn?: typeof fetch
    apiBaseUrl?: string
    timeoutMs?: number
  },
  recovery?: DingdingCredentialRecovery
): Promise<ConnectorDingdingResult<ConnectorDingdingAppStatus>> {
  const appKey = params.appKey.trim()
  const robotCode = params.robotCode?.trim() || appKey
  const bots = context.getBots()
  const targetBot = bots.find((bot) => bot.id === params.botId)
  if (!targetBot) {
    return fail('bot_not_found')
  }
  if (params.replaceAppKey && params.replaceAppKey !== appKey) {
    return fail('app_key_mismatch')
  }
  if (
    params.replaceAppKey &&
    !botDingdingApps(targetBot).some((app) => app.appKey === params.replaceAppKey)
  ) {
    return fail('app_not_found')
  }
  if (
    bots.some(
      (bot) => bot.id !== params.botId && botDingdingApps(bot).some((app) => app.appKey === appKey)
    )
  ) {
    return fail('app_key_owned')
  }
  if (!initialHost && !recovery) {
    return fail('dingding_off')
  }

  const verification = await verifyDingdingCredentials(
    { appKey, appSecret: params.appSecret },
    {
      ...(context.fetchFn ? { fetchFn: context.fetchFn } : {}),
      ...(context.apiBaseUrl ? { apiBaseUrl: context.apiBaseUrl } : {}),
      ...(context.timeoutMs !== undefined ? { timeoutMs: context.timeoutMs } : {})
    }
  )
  if (!verification.ok) {
    return verification
  }

  const existing = initialHost ? await initialHost.credentialStore.getApp(appKey) : null
  const sameInstallation = existing?.botId === params.botId
  const credInput: DingdingCredentialInput = {
    appKey,
    appSecret: params.appSecret,
    robotCode,
    botId: params.botId,
    ...(params.appName
      ? { appName: params.appName }
      : sameInstallation && existing?.appName
        ? { appName: existing.appName }
        : {}),
    ...(sameInstallation && existing?.botName ? { botName: existing.botName } : {}),
    ...(sameInstallation && existing?.tenantName ? { tenantName: existing.tenantName } : {}),
    ...(sameInstallation && existing?.ownerStaffId ? { ownerStaffId: existing.ownerStaffId } : {}),
    ...(sameInstallation && existing?.ownerName ? { ownerName: existing.ownerName } : {})
  }

  let host: DingdingHostService
  if (initialHost) {
    await initialHost.credentialStore.saveApp(credInput)
    host = initialHost
  } else {
    host = await recovery!.overwriteAndStart(credInput)
  }

  try {
    await context.updateBot(params.botId, (saved) => ({
      dingdingApps: [
        ...botDingdingApps(saved).filter((entry) => entry.appKey !== appKey),
        {
          appKey,
          robotCode,
          ...(credInput.appName ? { appName: credInput.appName } : {}),
          ...(credInput.botName ? { botName: credInput.botName } : {}),
          ...(credInput.ownerStaffId ? { ownerStaffId: credInput.ownerStaffId } : {}),
          ...(credInput.ownerName ? { ownerName: credInput.ownerName } : {})
        }
      ]
    }))
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'connect_failed')
  }

  await host.ensureConnected(appKey)
  const states = await host.listAppStates(params.botId)
  const app = states.find((entry) => entry.appKey === appKey)
  if (app) {
    return ok(app)
  }
  return ok({
    appKey,
    robotCode,
    botId: params.botId,
    ...(credInput.appName ? { appName: credInput.appName } : {}),
    ...(credInput.botName ? { botName: credInput.botName } : {}),
    ...(credInput.tenantName ? { tenantName: credInput.tenantName } : {}),
    ...(credInput.ownerStaffId ? { ownerStaffId: credInput.ownerStaffId } : {}),
    ...(credInput.ownerName ? { ownerName: credInput.ownerName } : {}),
    wsState: host.getConnectionState(appKey),
    wsHistory: host.getConnectionHistory(appKey),
    apiErrors: []
  })
}
