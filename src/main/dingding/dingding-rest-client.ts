// DingTalk outbound API wrapper: session-webhook markdown, proactive robot messages with cached
// access tokens, and the P1 card/emotion/download helpers sharing the same transport.
import {
  DINGDING_API_BASE,
  type DingdingApiErrorRecord
} from '../../shared/connector-bot-dingding-contract'
import type { DingdingAccessTokenCache } from './dingding-access-token'
import type { DingdingMarkdown } from './dingding-format'
import {
  asDingdingRecord,
  DingdingApiError,
  dingdingErrorFromResponse,
  fetchDingdingJson,
  isDingdingAuthError,
  readDingdingString,
  sanitizeDingdingPath,
  type DingdingFetchJson
} from './dingding-http'

export const DINGDING_PROACTIVE_SINGLE_PATH = '/v1.0/robot/oToMessages/batchSend'
export const DINGDING_PROACTIVE_GROUP_PATH = '/v1.0/robot/groupMessages/send'
export const DINGDING_DOWNLOAD_FILE_PATH = '/v1.0/robot/messageFiles/download'
export const DINGDING_EMOTION_REPLY_PATH = '/v1.0/robot/emotion/reply'
export const DINGDING_EMOTION_RECALL_PATH = '/v1.0/robot/emotion/recall'
export const DINGDING_CARD_CREATE_AND_DELIVER_PATH = '/v1.0/card/instances/createAndDeliver'
export const DINGDING_CARD_INSTANCE_PATH = '/v1.0/card/instances'
export const DINGDING_CARD_STREAMING_PATH = '/v1.0/card/streaming'

/** Errors kept for the diagnostics endpoint (latest last). */
export const DINGDING_REST_ERROR_LIMIT = 20

export type DingdingRestClientOptions = {
  appKey: string
  tokenCache: DingdingAccessTokenCache
  fetchJson?: DingdingFetchJson
  now?: () => number
  apiBase?: string
  onApiError?: (record: DingdingApiErrorRecord) => void
}

export class DingdingRestClient {
  readonly appKey: string
  private readonly tokenCache: DingdingAccessTokenCache
  private readonly fetchJson: DingdingFetchJson
  private readonly now: () => number
  private readonly apiBase: string
  private readonly onApiError?: (record: DingdingApiErrorRecord) => void
  private readonly errors: DingdingApiErrorRecord[] = []

  constructor(options: DingdingRestClientOptions) {
    this.appKey = options.appKey
    this.tokenCache = options.tokenCache
    this.fetchJson = options.fetchJson ?? fetchDingdingJson
    this.now = options.now ?? Date.now
    this.apiBase = options.apiBase ?? DINGDING_API_BASE
    this.onApiError = options.onApiError
  }

  lastErrors(): DingdingApiErrorRecord[] {
    return [...this.errors]
  }

  async sendSessionWebhook(webhook: string, markdown: DingdingMarkdown): Promise<void> {
    const path = sanitizeDingdingPath(webhook)
    await this.track(path, async () => {
      const response = await this.fetchJson({
        url: webhook,
        method: 'POST',
        body: { msgtype: 'markdown', markdown: { title: markdown.title, text: markdown.text } }
      })
      const failure = dingdingErrorFromResponse(path, response)
      if (failure) {
        throw failure
      }
    })
  }

  async sendProactiveSingle(
    robotCode: string,
    staffId: string,
    markdown: DingdingMarkdown
  ): Promise<void> {
    await this.postAuthed(DINGDING_PROACTIVE_SINGLE_PATH, {
      robotCode,
      userIds: [staffId],
      msgKey: 'sampleMarkdown',
      msgParam: JSON.stringify({ title: markdown.title, text: markdown.text })
    })
  }

  async sendProactiveGroup(
    robotCode: string,
    conversationId: string,
    markdown: DingdingMarkdown
  ): Promise<void> {
    await this.postAuthed(DINGDING_PROACTIVE_GROUP_PATH, {
      robotCode,
      openConversationId: conversationId,
      msgKey: 'sampleMarkdown',
      msgParam: JSON.stringify({ title: markdown.title, text: markdown.text })
    })
  }

  /** P1 attachment download: resolve a callback's downloadCode to a short-lived file URL. */
  async downloadMessageFile(robotCode: string, downloadCode: string): Promise<string> {
    const body = await this.postAuthed(DINGDING_DOWNLOAD_FILE_PATH, { robotCode, downloadCode })
    const downloadUrl = readDingdingString(asDingdingRecord(body), 'downloadUrl')
    if (!downloadUrl) {
      throw new DingdingApiError({
        httpStatus: 200,
        code: 'invalid_response',
        message: 'DingTalk did not return a downloadUrl.',
        path: DINGDING_DOWNLOAD_FILE_PATH
      })
    }
    return downloadUrl
  }

  /** P1 reactions: the caller builds DingTalk's emotion body (robotCode/openMsgId/emotionName…). */
  async emotionReply(body: Record<string, unknown>): Promise<void> {
    await this.postAuthed(DINGDING_EMOTION_REPLY_PATH, body)
  }

  async emotionRecall(body: Record<string, unknown>): Promise<void> {
    await this.postAuthed(DINGDING_EMOTION_RECALL_PATH, body)
  }

  /** P1 interactive cards: create-and-deliver with the caller's template/model body. */
  async createAndDeliverCard(body: Record<string, unknown>): Promise<unknown> {
    return this.postAuthed(DINGDING_CARD_CREATE_AND_DELIVER_PATH, body)
  }

  /** Replace a delivered card's content through DingTalk's card-instance update API. */
  async updateCardInstance(body: Record<string, unknown>): Promise<void> {
    await this.authedRequest('PUT', DINGDING_CARD_INSTANCE_PATH, body)
  }

  async streamCard(body: Record<string, unknown>): Promise<void> {
    await this.authedRequest('PUT', DINGDING_CARD_STREAMING_PATH, body)
  }

  private async postAuthed(path: string, body: unknown): Promise<unknown> {
    return this.authedRequest('POST', path, body)
  }

  private async authedRequest(
    method: 'POST' | 'PUT',
    path: string,
    body: unknown
  ): Promise<unknown> {
    return this.track(path, async () => {
      let token = await this.tokenCache.get(this.appKey)
      let response = await this.fetchJson({
        url: `${this.apiBase}${path}`,
        method,
        headers: { 'x-acs-dingtalk-access-token': token },
        body
      })
      let failure = dingdingErrorFromResponse(path, response)
      if (failure && isDingdingAuthError(failure)) {
        this.tokenCache.invalidate(this.appKey)
        token = await this.tokenCache.get(this.appKey, { force: true })
        response = await this.fetchJson({
          url: `${this.apiBase}${path}`,
          method,
          headers: { 'x-acs-dingtalk-access-token': token },
          body
        })
        failure = dingdingErrorFromResponse(path, response)
      }
      if (failure) {
        throw failure
      }
      return response.body
    })
  }

  private async track<T>(path: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error: unknown) {
      const apiError =
        error instanceof DingdingApiError
          ? error
          : new DingdingApiError({
              httpStatus: 0,
              code: 'network_error',
              message: error instanceof Error ? error.message : 'DingTalk request failed',
              path
            })
      this.recordError(apiError)
      throw apiError
    }
  }

  private recordError(error: DingdingApiError): void {
    const record: DingdingApiErrorRecord = {
      at: this.now(),
      path: error.path,
      httpStatus: error.httpStatus,
      code: error.code,
      ...(error.message ? { message: error.message } : {})
    }
    this.errors.push(record)
    if (this.errors.length > DINGDING_REST_ERROR_LIMIT) {
      this.errors.splice(0, this.errors.length - DINGDING_REST_ERROR_LIMIT)
    }
    this.onApiError?.(record)
  }
}
