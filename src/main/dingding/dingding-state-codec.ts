// Snapshot schema, parser and atomic file helpers for the DingTalk local state file.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

export type DingdingSeenMessage = { appKey: string; msgId: string; seenAt: number }

const DingdingSeenMessageSchema = lazyZodSchema(() =>
  z.object({
    appKey: z.string(),
    msgId: z.string(),
    seenAt: z.number()
  })
)

/** Someone Who-can-ask first saw in this app; admission records every inbound sender. */
export type DingdingSeenPerson = {
  appKey: string
  staffId: string
  name: string
  lastSeenAt: number
}

const DingdingSeenPersonSchema = lazyZodSchema(() =>
  z.object({
    appKey: z.string(),
    staffId: z.string(),
    name: z.string(),
    lastSeenAt: z.number()
  })
)

/** Where the replies of one DingTalk conversation go (written by admission, drained by reply delivery). */
export type DingdingLinkRecord = {
  appKey: string
  conversationId: string
  conversationType: '1' | '2'
  botId: string
  title?: string
  senderStaffId: string
  senderNick?: string
  robotCode: string
  sessionWebhook?: string
  sessionWebhookExpiredTime?: number
  /** The msgId of the last admitted inbound message, the target of a Thinking reaction. */
  lastMessageId?: string
  updatedAt: number
}

const DingdingLinkRecordSchema = lazyZodSchema(() =>
  z.object({
    appKey: z.string(),
    conversationId: z.string(),
    conversationType: z.union([z.literal('1'), z.literal('2')]),
    botId: z.string(),
    title: z.string().optional(),
    senderStaffId: z.string(),
    senderNick: z.string().optional(),
    robotCode: z.string(),
    sessionWebhook: z.string().optional(),
    sessionWebhookExpiredTime: z.number().optional(),
    lastMessageId: z.string().optional(),
    updatedAt: z.number()
  })
)

/** One reply part already delivered, so a restart or retry never sends it twice. */
export type DingdingSentReply = {
  appKey: string
  deliveryId: string
  partIndex: number
  sentAt: number
}

const DingdingSentReplySchema = lazyZodSchema(() =>
  z.object({
    appKey: z.string(),
    deliveryId: z.string(),
    partIndex: z.number(),
    sentAt: z.number()
  })
)

/** One posted interactive prompt card, kept so a restart can settle it (retire its buttons). */
export type DingdingPendingCard = {
  outTrackId: string
  appKey: string
  externalId: string
  promptId: string
}

const DingdingPendingCardSchema = lazyZodSchema(() =>
  z.object({
    outTrackId: z.string(),
    appKey: z.string(),
    externalId: z.string(),
    promptId: z.string()
  })
)

/** seenPeople / links belong to admission; sentReplies to reply delivery. All share this file. */
const DingdingStateSnapshotSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    seenMessages: z.array(DingdingSeenMessageSchema),
    seenPeople: z.array(DingdingSeenPersonSchema).optional().catch(undefined),
    links: z.array(DingdingLinkRecordSchema).optional().catch(undefined),
    sentReplies: z.array(DingdingSentReplySchema).optional().catch(undefined),
    pendingCards: z.array(DingdingPendingCardSchema).optional().catch(undefined)
  })
)

export type DingdingStateSnapshot = {
  version: 1
  seenMessages: DingdingSeenMessage[]
  seenPeople?: DingdingSeenPerson[]
  links?: DingdingLinkRecord[]
  sentReplies?: DingdingSentReply[]
  pendingCards?: DingdingPendingCard[]
}

export function pairKey(appKey: string, id: string): string {
  return `${appKey}\0${id}`
}

function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

export function parseDingdingSnapshot(raw: string): DingdingStateSnapshot | 'corrupt' | 'newer' {
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return 'corrupt'
  }
  const parsed = DingdingStateSnapshotSchema.safeParse(json)
  if (parsed.success) {
    return parsed.data
  }
  const version = typeof json === 'object' && json !== null && 'version' in json ? json.version : 0
  return typeof version === 'number' && version > 1 ? 'newer' : 'corrupt'
}

export function serializeDingdingSnapshot(snapshot: DingdingStateSnapshot): string {
  return JSON.stringify({
    version: 1,
    seenMessages: snapshot.seenMessages,
    ...(snapshot.seenPeople !== undefined ? { seenPeople: snapshot.seenPeople } : {}),
    ...(snapshot.links !== undefined ? { links: snapshot.links } : {}),
    ...(snapshot.sentReplies !== undefined ? { sentReplies: snapshot.sentReplies } : {}),
    ...(snapshot.pendingCards !== undefined ? { pendingCards: snapshot.pendingCards } : {})
  })
}

export async function readDingdingSnapshotFile(
  filePath: string
): Promise<
  { status: 'ok'; snapshot: DingdingStateSnapshot } | { status: 'missing' | 'backup' | 'error' }
> {
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (error) {
    if (isEnoent(error)) {
      return { status: 'missing' }
    }
    console.warn('[dingding] Failed to read state file; keeping it untouched:', error)
    return { status: 'error' }
  }
  const snapshot = parseDingdingSnapshot(raw)
  if (typeof snapshot === 'string') {
    // Preserve unreadable or newer-version state files instead of overwriting them.
    await rename(filePath, `${filePath}.${snapshot}.bak`)
    return { status: 'backup' }
  }
  return { status: 'ok', snapshot }
}

export async function writeDingdingSnapshotFile(filePath: string, payload: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 })
    await rename(tmpPath, filePath)
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined)
    throw error
  }
}
