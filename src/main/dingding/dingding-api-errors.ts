// Bounded, redacted DingTalk API-error history for status and diagnostics: at most the latest 20
// entries, each reduced to the status code, the error code and the sanitized API path.
import type { DingdingApiErrorRecord } from '../../shared/connector-bot-dingding-contract'

export const MAX_API_ERRORS = 20

export type DingdingApiErrorEntry = {
  at: number
  path: string
  httpStatus: number
  code: string
}

const DINGDING_ID_SEGMENT = /^(?:cid|staff|msg|open|user|manager|ding|conv)[A-Za-z0-9_-]+$/i
const DINGDING_OPAQUE_SEGMENT = /^[A-Za-z0-9_-]*\d[A-Za-z0-9_-]{7,}$/

/**
 * Keeps only an API path: no query string (capability tokens travel there) and no id-looking
 * segments (conversationId / staffId / downloadCode…). Only the endpoint shape is diagnostic.
 */
export function sanitizeDingdingPath(url: string): string {
  let path: string
  try {
    path = new URL(url).pathname
  } catch {
    path = (url.split('#')[0] ?? '').split('?')[0] ?? ''
  }
  return path
    .split('/')
    .map((segment) =>
      segment && (DINGDING_ID_SEGMENT.test(segment) || DINGDING_OPAQUE_SEGMENT.test(segment))
        ? ':id'
        : segment
    )
    .join('/')
}

/** The latest API errors of one app (or a standalone log): push trims the oldest, list copies. */
export class DingdingApiErrorLog {
  private records: DingdingApiErrorEntry[] = []

  constructor(private readonly appKey: string = '') {}

  push(record: DingdingApiErrorRecord | DingdingApiErrorEntry): void {
    this.records.push({
      at: record.at,
      path: sanitizeDingdingPath(record.path),
      httpStatus: record.httpStatus,
      code: record.code
    })
    if (this.records.length > MAX_API_ERRORS) {
      this.records.splice(0, this.records.length - MAX_API_ERRORS)
    }
  }

  list(): DingdingApiErrorEntry[] {
    return this.records.map((record) => ({ ...record }))
  }

  clearApp(appKey?: string): void {
    if (appKey === undefined || appKey === this.appKey) {
      this.records = []
    }
  }
}
