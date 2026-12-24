// Raw DingTalk robot-message callback parsing. Every field is read from the raw JSON: a typed SDK
// model drops text.isReplyMsg / text.repliedMsg, and those carry quoted replies.
import type { InboundAttachmentItem } from '../external-conversations/connector-inbound-attachments'
import { listDingdingAttachments } from './dingding-attachments'

export const DINGDING_OLD_MESSAGE_MS = 5 * 60 * 1_000

export type DingdingAtUser = { dingtalkId?: string; staffId?: string }

export type DingdingRepliedMessage = { msgType?: string; content?: string }

export type DingdingInboundMessage = {
  conversationId: string
  /** "1" is a direct chat and "2" a group; DingTalk has no thread id for either. */
  conversationType: '1' | '2'
  conversationTitle?: string
  msgId: string
  /** Milliseconds since the epoch (DingTalk sends seconds; both forms are accepted). */
  createAt: number
  senderStaffId?: string
  senderNick?: string
  chatbotCorpId?: string
  chatbotUserId?: string
  robotCode?: string
  sessionWebhook?: string
  sessionWebhookExpiredTime?: number
  msgtype: string
  /** The message's plain text, with any leading @mention removed. */
  text: string
  atUsers: DingdingAtUser[]
  isInAtList?: boolean
  isReplyMsg?: boolean
  repliedMsg?: DingdingRepliedMessage
  /** Picture/file attachments carried by the callback (downloadCode etc.), ready for the shared pipeline. */
  attachments?: InboundAttachmentItem[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function epochMs(value: unknown): number | undefined {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : Number.NaN
  if (!Number.isFinite(n) || n <= 0) {
    return undefined
  }
  return n < 1e12 ? n * 1000 : n
}

function atUsersOf(value: unknown): DingdingAtUser[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.flatMap((entry) => {
    const record = asRecord(entry)
    if (!record) {
      return []
    }
    const dingtalkId = nonEmptyString(record.dingtalkId)
    const staffId = nonEmptyString(record.staffId)
    return [{ ...(dingtalkId ? { dingtalkId } : {}), ...(staffId ? { staffId } : {}) }]
  })
}

function repliedContentText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value
  }
  const record = asRecord(value)
  if (!record) {
    return undefined
  }
  return nonEmptyString(record.text) ?? nonEmptyString(record.content)
}

function repliedMessageOf(
  text: Record<string, unknown> | null
): DingdingRepliedMessage | undefined {
  const replied = asRecord(text?.repliedMsg)
  if (!replied) {
    return undefined
  }
  const msgType = nonEmptyString(replied.msgType)
  const content = repliedContentText(replied.content)
  return { ...(msgType ? { msgType } : {}), ...(content !== undefined ? { content } : {}) }
}

/**
 * Removes the leading @mention DingTalk puts into a group message's text. Full-width spaces and
 * consecutive leading mentions are handled; the rest of the message is returned trimmed.
 */
export function stripDingdingAt(content: string, _atUsers: readonly DingdingAtUser[] = []): string {
  return content.replace(/^(?:[\s\u3000]*@[^\s@]+)+/u, '').trim()
}

function richTextPlainText(content: Record<string, unknown> | null): string | null {
  if (!content || !Array.isArray(content.richText)) {
    return null
  }
  const parts: string[] = []
  for (const entry of content.richText) {
    const record = asRecord(entry)
    if (record && typeof record.text === 'string') {
      parts.push(record.text)
    }
  }
  return parts.join('').trim()
}

/**
 * Parses the raw `data` string of a DingTalk robot message callback. Non-text messages return null
 * (attachments are a later subitem); an SDK typed model is never used to narrow `text`.
 */
export function parseDingdingBotMessage(raw: unknown): DingdingInboundMessage | null {
  let input: unknown = raw
  if (typeof raw === 'string') {
    try {
      input = JSON.parse(raw)
    } catch {
      return null
    }
  }
  const record = asRecord(input)
  if (!record) {
    return null
  }
  const msgtype = nonEmptyString(record.msgtype) ?? ''
  const textField = asRecord(record.text)
  const attachments = listDingdingAttachments(record)
  let text: string
  if (msgtype === 'text') {
    if (!textField || typeof textField.content !== 'string') {
      return null
    }
    text = textField.content
  } else if (msgtype === 'richText') {
    const plain = richTextPlainText(asRecord(record.content))
    if (plain === null) {
      return null
    }
    text = plain
  } else if (attachments.length > 0) {
    text = ''
  } else {
    return null
  }
  const repliedMsg = repliedMessageOf(textField)
  const isReplyMsg = asBoolean(textField?.isReplyMsg)
  const sessionWebhookExpiredTime = epochMs(record.sessionWebhookExpiredTime)
  return {
    conversationId: nonEmptyString(record.conversationId) ?? '',
    conversationType: String(record.conversationType) === '2' ? '2' : '1',
    conversationTitle: nonEmptyString(record.conversationTitle),
    msgId: nonEmptyString(record.msgId) ?? '',
    createAt: epochMs(record.createAt) ?? 0,
    senderStaffId: nonEmptyString(record.senderStaffId),
    senderNick: nonEmptyString(record.senderNick),
    chatbotCorpId: nonEmptyString(record.chatbotCorpId),
    chatbotUserId: nonEmptyString(record.chatbotUserId),
    robotCode: nonEmptyString(record.robotCode),
    sessionWebhook: nonEmptyString(record.sessionWebhook),
    sessionWebhookExpiredTime,
    msgtype,
    text,
    atUsers: atUsersOf(record.atUsers),
    isInAtList: asBoolean(record.isInAtList),
    isReplyMsg,
    repliedMsg,
    ...(attachments.length > 0 ? { attachments } : {})
  }
}
