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

/** Other connector subitems add seenPeople / links / sentReplies to the same file; keep them intact. */
const DingdingStateSnapshotSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    seenMessages: z.array(DingdingSeenMessageSchema),
    seenPeople: z.array(z.unknown()).optional(),
    links: z.array(z.unknown()).optional(),
    sentReplies: z.array(z.unknown()).optional()
  })
)

export type DingdingStateSnapshot = {
  version: 1
  seenMessages: DingdingSeenMessage[]
  seenPeople?: unknown[]
  links?: unknown[]
  sentReplies?: unknown[]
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
    ...(snapshot.sentReplies !== undefined ? { sentReplies: snapshot.sentReplies } : {})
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
