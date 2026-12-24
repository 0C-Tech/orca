import { describe, expect, it } from 'vitest'
import { DINGDING_TOKEN_REFRESH_MARGIN_MS, DingdingAccessTokenCache } from './dingding-access-token'
import { DingdingApiError, type DingdingFetchJson } from './dingding-http'

const APP = 'dingding-app-key'

function harness(responder?: DingdingFetchJson) {
  let now = 1_000_000
  const calls: { url: string; body: unknown }[] = []
  let issued = 0
  const fetchJson: DingdingFetchJson =
    responder ??
    (async (request) => {
      calls.push({ url: request.url, body: request.body })
      issued += 1
      return { status: 200, body: { accessToken: `tok-${issued}`, expireIn: 7_200 } }
    })
  const cache = new DingdingAccessTokenCache({
    getAppSecret: async () => 'app-secret',
    fetchJson,
    now: () => now
  })
  return {
    cache,
    calls,
    now: () => now,
    advance: (ms: number) => {
      now += ms
    }
  }
}

describe('DingdingAccessTokenCache', () => {
  it('reuses a fresh token and posts appKey+appSecret only when it expires', async () => {
    const h = harness()
    expect(await h.cache.get(APP)).toBe('tok-1')
    expect(await h.cache.get(APP)).toBe('tok-1')
    expect(h.calls).toHaveLength(1)
    expect(h.calls[0]).toEqual({
      url: 'https://api.dingtalk.com/v1.0/oauth2/accessToken',
      body: { appKey: APP, appSecret: 'app-secret' }
    })

    h.advance(7_200_000 - DINGDING_TOKEN_REFRESH_MARGIN_MS - 1)
    expect(await h.cache.get(APP)).toBe('tok-1')
    expect(h.calls).toHaveLength(1)

    h.advance(1)
    expect(await h.cache.get(APP)).toBe('tok-2')
    expect(h.calls).toHaveLength(2)
  })

  it('coalesces concurrent gets into one token request', async () => {
    const started = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<{ status: number; body: unknown }>()
    let requests = 0
    const h = harness(async () => {
      requests += 1
      started.resolve()
      return gate.promise
    })
    const first = h.cache.get(APP)
    const second = h.cache.get(APP)
    await started.promise
    gate.resolve({ status: 200, body: { accessToken: 'tok-one', expireIn: 7_200 } })
    expect(await Promise.all([first, second])).toEqual(['tok-one', 'tok-one'])
    expect(requests).toBe(1)
  })

  it('forces a refetch after invalidate, and surfaces DingTalk code/message without the secret', async () => {
    const h = harness()
    expect(await h.cache.get(APP)).toBe('tok-1')
    h.cache.invalidate(APP)
    expect(await h.cache.get(APP)).toBe('tok-2')
    h.cache.invalidate(APP)
    expect(await h.cache.get(APP, { force: true })).toBe('tok-3')
    expect(h.calls).toHaveLength(3)

    const failing = harness(async () => ({
      status: 401,
      body: { code: 'InvalidAuthentication', message: 'invalid appSecret' }
    }))
    const error = await failing.cache.get(APP).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(DingdingApiError)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: asserted to be a DingdingApiError on the line above.
    expect((error as DingdingApiError).code).toBe('InvalidAuthentication')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: asserted to be a DingdingApiError on the line above.
    expect((error as DingdingApiError).message).toContain('invalid appSecret')
    expect(JSON.stringify(error)).not.toContain('app-secret')
  })
})
