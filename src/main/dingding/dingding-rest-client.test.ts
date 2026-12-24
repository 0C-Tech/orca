import { describe, expect, it } from 'vitest'
import { DingdingAccessTokenCache } from './dingding-access-token'
import { dingdingMarkdown } from './dingding-format'
import { DingdingApiError, type DingdingFetchJson } from './dingding-http'
import {
  DINGDING_PROACTIVE_GROUP_PATH,
  DINGDING_PROACTIVE_SINGLE_PATH,
  DingdingRestClient
} from './dingding-rest-client'

const APP = 'dingding-app-key'

type Recorded = { url: string; method: string; headers?: Record<string, string>; body?: unknown }

function harness(apiResponder?: (request: Recorded) => { status: number; body: unknown }) {
  let now = 1_700_000_000_000
  const requests: Recorded[] = []
  let tokens = 0
  const fetchJson: DingdingFetchJson = async (request) => {
    requests.push(request)
    if (request.url.includes('/oauth2/accessToken')) {
      tokens += 1
      return { status: 200, body: { accessToken: `tok-${tokens}`, expireIn: 7_200 } }
    }
    return apiResponder?.(request) ?? { status: 200, body: {} }
  }
  const tokenCache = new DingdingAccessTokenCache({
    getAppSecret: async () => 'app-secret',
    fetchJson,
    now: () => now
  })
  const errors: unknown[] = []
  const client = new DingdingRestClient({
    appKey: APP,
    tokenCache,
    fetchJson,
    now: () => now,
    onApiError: (record) => errors.push(record)
  })
  return { client, requests, errors, tokens: () => tokens }
}

describe('DingdingRestClient', () => {
  it('posts a markdown message to the callback sessionWebhook without a token', async () => {
    const h = harness()
    await h.client.sendSessionWebhook('https://oapi.dingtalk.com/robot/sendBySession?session=s1', {
      title: '回复',
      text: '**hello**'
    })
    expect(h.requests).toHaveLength(1)
    expect(h.requests[0]!.url).toContain('sendBySession?session=s1')
    expect(h.requests[0]!.body).toEqual({
      msgtype: 'markdown',
      markdown: { title: '回复', text: '**hello**' }
    })
    expect(h.requests[0]!.headers).toBeUndefined()
  })

  it('sends proactive direct messages with robotCode and userIds', async () => {
    const h = harness()
    await h.client.sendProactiveSingle('robot-1', 'staff-1', dingdingMarkdown('hi there'))
    const tokenRequest = h.requests[0]!
    expect(tokenRequest.url).toBe('https://api.dingtalk.com/v1.0/oauth2/accessToken')
    const send = h.requests[1]!
    expect(send.url).toBe(`https://api.dingtalk.com${DINGDING_PROACTIVE_SINGLE_PATH}`)
    expect(send.headers).toEqual({ 'x-acs-dingtalk-access-token': 'tok-1' })
    expect(send.body).toMatchObject({
      robotCode: 'robot-1',
      userIds: ['staff-1'],
      msgKey: 'sampleMarkdown'
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test inspects the fake request body shaped by the production client.
    expect(JSON.parse((send.body as { msgParam: string }).msgParam)).toEqual({
      title: '回复',
      text: 'hi there'
    })
  })

  it('sends proactive group messages by openConversationId with robotCode', async () => {
    const h = harness()
    await h.client.sendProactiveGroup('robot-1', 'cid-group-1', dingdingMarkdown('hello group'))
    const send = h.requests[1]!
    expect(send.url).toBe(`https://api.dingtalk.com${DINGDING_PROACTIVE_GROUP_PATH}`)
    expect(send.body).toMatchObject({
      robotCode: 'robot-1',
      openConversationId: 'cid-group-1',
      msgKey: 'sampleMarkdown'
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test inspects the fake request body shaped by the production client.
    expect(JSON.parse((send.body as { msgParam: string }).msgParam).text).toBe('hello group')
  })

  it('drops a rejected token, fetches a new one once, and retries the same call once', async () => {
    let attempts = 0
    const h = harness(() => {
      attempts += 1
      return attempts === 1
        ? { status: 401, body: { code: 'InvalidAuthentication', message: 'token expired' } }
        : { status: 200, body: {} }
    })
    await h.client.sendProactiveSingle('robot-1', 'staff-1', dingdingMarkdown('hi'))
    expect(h.tokens()).toBe(2)
    const sends = h.requests.filter((r) => r.url.includes(DINGDING_PROACTIVE_SINGLE_PATH))
    expect(sends).toHaveLength(2)
    expect(sends[0]!.headers).toEqual({ 'x-acs-dingtalk-access-token': 'tok-1' })
    expect(sends[1]!.headers).toEqual({ 'x-acs-dingtalk-access-token': 'tok-2' })
  })

  it('records sanitized API errors without the webhook query string or a token', async () => {
    const h = harness(() => ({
      status: 200,
      body: { errcode: 310000, errmsg: 'keywords not in content' }
    }))
    const error = await h.client
      .sendSessionWebhook('https://oapi.dingtalk.com/robot/sendBySession?session=secret-session', {
        title: '回复',
        text: 'hello'
      })
      .catch((err: unknown) => err)
    expect(error).toBeInstanceOf(DingdingApiError)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: asserted to be a DingdingApiError on the line above.
    expect((error as DingdingApiError).code).toBe('310000')
    expect(h.errors).toHaveLength(1)
    expect(h.errors[0]).toMatchObject({
      path: '/robot/sendBySession',
      httpStatus: 200,
      code: '310000'
    })
    expect(JSON.stringify(h.errors)).not.toContain('secret-session')
  })

  it('keeps a bounded ring of the latest API errors', async () => {
    const h = harness(() => ({ status: 500, body: { code: 'ServerError', message: 'boom' } }))
    for (let i = 0; i < 25; i += 1) {
      await h.client
        .sendProactiveSingle('robot-1', 'staff-1', dingdingMarkdown('hi'))
        .catch(() => {})
    }
    expect(h.client.lastErrors()).toHaveLength(20)
    expect(h.client.lastErrors().every((record) => record.code === 'ServerError')).toBe(true)
  })
})
