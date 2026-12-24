// Access-token cache for one DingTalk app: refreshed 5 minutes before expiry, single-flight per app.
import {
  DINGDING_API_BASE,
  DINGDING_TOKEN_PATH
} from '../../shared/connector-bot-dingding-contract'
import {
  asDingdingRecord,
  DingdingApiError,
  dingdingErrorFromResponse,
  fetchDingdingJson,
  readDingdingNumber,
  readDingdingString,
  type DingdingFetchJson
} from './dingding-http'

export const DINGDING_TOKEN_REFRESH_MARGIN_MS = 300_000
const DEFAULT_EXPIRES_IN_SECONDS = 7_200

export type DingdingAccessTokenCacheDeps = {
  getAppSecret: (appKey: string) => Promise<string | null>
  fetchJson?: DingdingFetchJson
  now?: () => number
  apiBase?: string
}

export class DingdingAccessTokenCache {
  private readonly deps: DingdingAccessTokenCacheDeps
  private readonly fetchJson: DingdingFetchJson
  private readonly now: () => number
  private readonly apiBase: string
  private readonly tokens = new Map<string, { token: string; expiresAt: number }>()
  private readonly inflight = new Map<string, Promise<string>>()

  constructor(deps: DingdingAccessTokenCacheDeps) {
    this.deps = deps
    this.fetchJson = deps.fetchJson ?? fetchDingdingJson
    this.now = deps.now ?? Date.now
    this.apiBase = deps.apiBase ?? DINGDING_API_BASE
  }

  /** A still-fresh token is reused until 5 minutes before it expires. */
  async get(appKey: string, options: { force?: boolean } = {}): Promise<string> {
    const cached = this.tokens.get(appKey)
    if (
      !options.force &&
      cached &&
      this.now() < cached.expiresAt - DINGDING_TOKEN_REFRESH_MARGIN_MS
    ) {
      return cached.token
    }
    const pending = this.inflight.get(appKey)
    if (pending) {
      return pending
    }
    let run: Promise<string>
    run = this.fetchToken(appKey).finally(() => {
      if (this.inflight.get(appKey) === run) {
        this.inflight.delete(appKey)
      }
    })
    this.inflight.set(appKey, run)
    return run
  }

  /** Drops a token the API has just rejected, so the next get asks DingTalk again. */
  invalidate(appKey: string): void {
    this.tokens.delete(appKey)
  }

  peek(appKey: string): { token: string; expiresAt: number } | undefined {
    return this.tokens.get(appKey)
  }

  clear(): void {
    this.tokens.clear()
    this.inflight.clear()
  }

  private async fetchToken(appKey: string): Promise<string> {
    const appSecret = await this.deps.getAppSecret(appKey)
    if (!appSecret) {
      throw new DingdingApiError({
        httpStatus: 400,
        code: 'app_not_configured',
        message: 'DingTalk app credentials are missing.',
        path: DINGDING_TOKEN_PATH
      })
    }
    let response
    try {
      response = await this.fetchJson({
        url: `${this.apiBase}${DINGDING_TOKEN_PATH}`,
        method: 'POST',
        body: { appKey, appSecret }
      })
    } catch (error: unknown) {
      throw new DingdingApiError({
        httpStatus: 0,
        code: 'network_error',
        message: error instanceof Error ? error.message : 'DingTalk token request failed',
        path: DINGDING_TOKEN_PATH
      })
    }
    const failure = dingdingErrorFromResponse(DINGDING_TOKEN_PATH, response)
    if (failure) {
      throw failure
    }
    const body = asDingdingRecord(response.body)
    const token = readDingdingString(body, 'accessToken')
    if (!token) {
      throw new DingdingApiError({
        httpStatus: response.status,
        code: 'invalid_response',
        message: 'DingTalk did not return an accessToken.',
        path: DINGDING_TOKEN_PATH
      })
    }
    const expireIn = readDingdingNumber(body, 'expireIn') ?? DEFAULT_EXPIRES_IN_SECONDS
    this.tokens.set(appKey, {
      token,
      expiresAt: this.now() + Math.max(0, expireIn) * 1_000
    })
    return token
  }
}
