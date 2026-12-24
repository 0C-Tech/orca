// DingTalk inbound attachment adapter on the shared connector attachment pipeline: picture/file
// callbacks resolve their downloadCode through messageFiles/download, then fetch and hand the
// bytes to the shared resolver (size caps, sniffing, attachment store, notices).
import {
  FetchResponseBodyTooLargeError,
  readFetchResponseBytesWithinLimit
} from '../../shared/network/fetch-response-body'
import {
  formatInboundPromptWithAttachments,
  resolveInboundAttachments,
  InboundAttachmentError,
  type InboundAttachmentItem,
  type PlatformAttachmentAdapter
} from '../external-conversations/connector-inbound-attachments'
import {
  asDingdingRecord,
  DingdingApiError,
  readDingdingNumber,
  readDingdingString
} from './dingding-http'
import type { DingdingRoutedInbound } from './dingding-router'
import type { DingdingInboundMessage } from './dingding-message-parse'

/** All attachments a raw robot callback carries, in the order the shared pipeline should try them. */
export function listDingdingAttachments(raw: unknown): InboundAttachmentItem[] {
  const record = asDingdingRecord(raw)
  if (!record) {
    return []
  }
  const msgtype = readDingdingString(record, 'msgtype') ?? ''
  const content = asDingdingRecord(record.content)
  if (msgtype === 'picture' || msgtype === 'image') {
    const item = pictureAttachment(content)
    return item ? [item] : []
  }
  if (msgtype === 'file') {
    const item = fileAttachment(content)
    return item ? [item] : []
  }
  if (msgtype === 'richText' && content && Array.isArray(content.richText)) {
    const items: InboundAttachmentItem[] = []
    for (const entry of content.richText) {
      const node = asDingdingRecord(entry)
      if (!node) {
        continue
      }
      const code =
        readDingdingString(node, 'pictureDownloadCode') ?? readDingdingString(node, 'downloadCode')
      if (code) {
        items.push({
          key: code,
          name: readDingdingString(node, 'fileName') ?? 'image',
          kind: 'image'
        })
      }
    }
    return items
  }
  return []
}

function pictureAttachment(content: Record<string, unknown> | null): InboundAttachmentItem | null {
  const code = readDingdingString(content, 'downloadCode')
  if (!code) {
    return null
  }
  const sizeBytes =
    readDingdingNumber(content, 'sizeBytes') ?? readDingdingNumber(content, 'fileSize')
  return {
    key: code,
    name: readDingdingString(content, 'fileName') ?? 'image',
    kind: 'image',
    ...(sizeBytes !== undefined ? { sizeBytes } : {})
  }
}

function fileAttachment(content: Record<string, unknown> | null): InboundAttachmentItem | null {
  const code = readDingdingString(content, 'downloadCode')
  if (!code) {
    return null
  }
  const sizeBytes =
    readDingdingNumber(content, 'sizeBytes') ?? readDingdingNumber(content, 'fileSize')
  return {
    key: code,
    name: readDingdingString(content, 'fileName') ?? 'file',
    kind: 'file',
    ...(sizeBytes !== undefined ? { sizeBytes } : {})
  }
}

export type DingdingAttachmentDeps = {
  robotCode: string
  /** `DingdingRestClient.downloadMessageFile`: resolves a downloadCode to a short-lived URL. */
  downloadMessageFile: (robotCode: string, downloadCode: string) => Promise<string>
  fetchFn?: typeof fetch
}

function mapDownloadError(error: unknown): InboundAttachmentError {
  if (error instanceof InboundAttachmentError) {
    return error
  }
  if (error instanceof FetchResponseBodyTooLargeError) {
    return new InboundAttachmentError('too_large', error.message)
  }
  if (error instanceof DingdingApiError) {
    const kind =
      error.httpStatus === 413
        ? 'too_large'
        : error.httpStatus === 401 || error.httpStatus === 403
          ? 'permission'
          : 'failed'
    return new InboundAttachmentError(kind, error.message)
  }
  return new InboundAttachmentError('failed')
}

/**
 * Downloads one attachment through its callback downloadCode. Every failure becomes an
 * InboundAttachmentError so the shared resolver degrades to a notice and never fails the message.
 */
export async function downloadDingdingAttachment(
  item: InboundAttachmentItem,
  options: { maxBytes: number; signal: AbortSignal },
  deps: DingdingAttachmentDeps
): Promise<Buffer> {
  if (item.sizeBytes !== undefined && item.sizeBytes > options.maxBytes) {
    throw new InboundAttachmentError('too_large')
  }
  if (!item.key) {
    throw new InboundAttachmentError('failed')
  }
  try {
    const downloadUrl = await deps.downloadMessageFile(deps.robotCode, item.key)
    const response = await (deps.fetchFn ?? fetch)(downloadUrl, { signal: options.signal })
    if (!response.ok) {
      const kind =
        response.status === 413
          ? 'too_large'
          : response.status === 401 || response.status === 403
            ? 'permission'
            : 'failed'
      await response.body?.cancel().catch(() => undefined)
      throw new InboundAttachmentError(
        kind,
        `DingTalk file download failed (HTTP ${response.status})`
      )
    }
    const bytes = await readFetchResponseBytesWithinLimit(response, options.maxBytes)
    return Buffer.from(bytes)
  } catch (error) {
    throw mapDownloadError(error)
  }
}

export function createDingdingAttachmentAdapter(
  deps: DingdingAttachmentDeps
): PlatformAttachmentAdapter<DingdingInboundMessage> {
  return {
    listAttachments: (message) => message.attachments ?? [],
    downloadAttachment: (item, options) => downloadDingdingAttachment(item, options, deps)
  }
}

export type DingdingAttachmentSource = {
  /** Resolves a callback downloadCode through the host's DingTalk REST client (messageFiles/download). */
  downloadMessageFile?: (appKey: string, robotCode: string, downloadCode: string) => Promise<string>
  fetchFn?: typeof fetch
}

/**
 * Downloads picture/file attachments through the shared inbound pipeline (caps, sniffing, store)
 * and returns the prompt enriched with attachment lines. A failed download leaves the text intact
 * and only adds the shared notice; it never fails the message.
 */
export async function prepareDingdingAttachments(
  routed: DingdingRoutedInbound,
  source: DingdingAttachmentSource,
  context: {
    agent: string
    ensureChat: () => Promise<unknown> | undefined
    notify: (text: string) => Promise<boolean>
  }
): Promise<{ text: string; images: string[] }> {
  const { appKey, app, event } = routed
  const attachments = event.attachments ?? []
  const download = source.downloadMessageFile
  if (attachments.length === 0 || !download) {
    return { text: event.text, images: [] }
  }
  try {
    const resolved = await resolveInboundAttachments(
      {
        listAttachments: () => attachments,
        downloadAttachment: (item, options) =>
          downloadDingdingAttachment(item, options, {
            robotCode: app.robotCode ?? appKey,
            downloadMessageFile: (robotCode, downloadCode) =>
              download(appKey, robotCode, downloadCode),
            ...(source.fetchFn ? { fetchFn: source.fetchFn } : {})
          })
      },
      event,
      {
        agent: context.agent,
        ensureChat: context.ensureChat
      }
    )
    if (resolved.notice) {
      await context.notify(resolved.notice)
    }
    return {
      text: formatInboundPromptWithAttachments([event.text], resolved.promptLines),
      images: resolved.inlineImagePaths
    }
  } catch {
    await context
      .notify('Could not download an attachment; please resend it or paste its text.')
      .catch(() => false)
    return { text: event.text, images: [] }
  }
}
