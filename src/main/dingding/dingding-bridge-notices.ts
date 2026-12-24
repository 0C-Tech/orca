// Notices and copy for the DingTalk admission bridge: session-webhook notices, readable refusal
// lines and the stop verbs.
import type { Bot } from '../../shared/bot-types'
import type { ConnectorFailure } from '../../shared/connectors/connector-cloud-contract'
import { connectorFailureSentence } from '../../shared/connectors/connector-failure-copy'
import { localTurnAwayNotice } from '../external-conversations/local-connector-admission'
import type { ConnectorRefusal } from '../external-conversations/external-conversation-types'
import type { DingdingInboundMessage } from './dingding-message-parse'

const NOTICE_TIMEOUT_MS = 10_000

/** Posts a short markdown notice through the callback's sessionWebhook while it is still fresh. */
export async function sendDingdingSessionNotice(
  event: Pick<DingdingInboundMessage, 'sessionWebhook' | 'sessionWebhookExpiredTime'>,
  text: string,
  options: { fetchFn?: typeof fetch; now?: () => number } = {}
): Promise<boolean> {
  const webhook = event.sessionWebhook?.trim()
  if (!webhook) {
    return false
  }
  const now = (options.now ?? Date.now)()
  if (event.sessionWebhookExpiredTime !== undefined && now >= event.sessionWebhookExpiredTime) {
    return false
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), NOTICE_TIMEOUT_MS)
  try {
    const response = await (options.fetchFn ?? fetch)(webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ msgtype: 'markdown', markdown: { title: '0tan', text } }),
      signal: controller.signal
    })
    let body: unknown = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    if (!response.ok) {
      return false
    }
    if (typeof body === 'object' && body !== null && 'errcode' in body) {
      const errcode = (body as { errcode?: unknown }).errcode
      return typeof errcode === 'number' ? errcode === 0 : true
    }
    return true
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/** A readable line for a delivery the shared seam refused after admission. */
export function dingdingRefusalText(
  bot: Pick<Bot, 'name' | 'paused'>,
  role: 'owner' | 'member' | null,
  reason: ConnectorRefusal,
  failure: ConnectorFailure | undefined,
  at: number
): string {
  if (failure) {
    return connectorFailureSentence(failure, { botName: bot.name, platform: process.platform }, at)
  }
  switch (reason) {
    case 'bot_paused':
      return localTurnAwayNotice(bot, role) ?? `${bot.name} is paused.`
    case 'connectors_disabled':
      return '0tan connectors are turned off.'
    case 'agent_not_reachable':
      return `${bot.name}’s agent isn’t reachable right now.`
    case 'disk_full':
      return `This computer is out of disk space, so ${bot.name} can’t run.`
    case 'unsupported_agent':
      return `${bot.name} can’t use its agent right now.`
    case 'delivery_backlog_full':
      return `${bot.name} is busy right now. Try again shortly.`
    default:
      return `This message wasn’t sent to ${bot.name}.`
  }
}

/** The shared stop verbs: a plain "stop" or "停" cancels the conversation's current turn. */
export function isStopCommand(text: string): boolean {
  const normalized = text.trim().toLowerCase()
  return normalized === 'stop' || normalized === '停'
}
