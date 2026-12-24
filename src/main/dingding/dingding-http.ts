// JSON transport and error shape shared by the DingTalk token cache and REST client. Nothing here
// ever logs a request body: AppSecret, access tokens and message text stay out of errors.
export const DINGDING_HTTP_TIMEOUT_MS = 15_000

export type DingdingHttpResponse = { status: number; body: unknown }

export type DingdingFetchJson = (request: {
  url: string
  method: 'GET' | 'POST' | 'PUT'
  headers?: Record<string, string>
  body?: unknown
  timeoutMs?: number
}) => Promise<DingdingHttpResponse>

export const fetchDingdingJson: DingdingFetchJson = async ({
  url,
  method,
  headers,
  body,
  timeoutMs
}) => {
  const response = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeoutMs ?? DINGDING_HTTP_TIMEOUT_MS)
  })
  const text = await response.text()
  let parsed: unknown = null
  if (text !== '') {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = null
    }
  }
  return { status: response.status, body: parsed }
}

export class DingdingApiError extends Error {
  readonly httpStatus: number
  readonly code: string
  readonly path: string

  constructor(input: { httpStatus: number; code: string; message: string; path: string }) {
    super(input.message)
    this.name = 'DingdingApiError'
    this.httpStatus = input.httpStatus
    this.code = input.code
    this.path = input.path
  }
}

export function asDingdingRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the typeof/Array guard narrows to a string-keyed record.
      (value as Record<string, unknown>)
    : null
}

export function readDingdingString(
  record: Record<string, unknown> | null,
  key: string
): string | undefined {
  const value = record?.[key]
  return typeof value === 'string' && value !== '' ? value : undefined
}

export function readDingdingNumber(
  record: Record<string, unknown> | null,
  key: string
): number | undefined {
  const value = record?.[key]
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value
  }
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value)
  }
  return undefined
}

// Path sanitization lives with the error history; re-exported here for the transport's callers.
export { sanitizeDingdingPath } from './dingding-api-errors'

/** Reads `code`/`message` from a DingTalk response without echoing the request. */
export function dingdingErrorFromResponse(
  path: string,
  response: DingdingHttpResponse
): DingdingApiError | null {
  const body = asDingdingRecord(response.body)
  if (response.status < 200 || response.status >= 300) {
    const code = readDingdingString(body, 'code') ?? `http_${response.status}`
    const message =
      readDingdingString(body, 'message') ?? `DingTalk request failed (HTTP ${response.status})`
    return new DingdingApiError({ httpStatus: response.status, code, message, path })
  }
  const errcode = body?.errcode
  if (typeof errcode === 'number' && errcode !== 0) {
    return new DingdingApiError({
      httpStatus: response.status,
      code: String(errcode),
      message: readDingdingString(body, 'errmsg') ?? `DingTalk error ${errcode}`,
      path
    })
  }
  if (body?.success === false) {
    return new DingdingApiError({
      httpStatus: response.status,
      code: readDingdingString(body, 'code') ?? 'not_success',
      message: readDingdingString(body, 'message') ?? 'DingTalk reported success=false',
      path
    })
  }
  return null
}

export function isDingdingAuthError(error: unknown): boolean {
  return (
    error instanceof DingdingApiError &&
    (error.httpStatus === 401 || error.code === 'InvalidAuthentication')
  )
}
