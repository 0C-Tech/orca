import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { makeTestBot } from '../bots/bot.test-fixture'
import {
  defaultDingdingCredentialStorePath,
  DingdingCredentialStore
} from './dingding-credential-store'
import type { DingdingHostService, DingdingHostServiceDeps } from './dingding-host-service'
import { DingdingHostService as HostService } from './dingding-host-service'
import { connectDingdingManual, verifyDingdingCredentials } from './dingding-setup-service'

const SECRET = 'ding-app-secret-value-1'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function fakeFetch(onToken: () => Response, onGateway: () => Response) {
  const calls: { url: string; body: Record<string, unknown> }[] = []
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    calls.push({ url, body })
    return url.endsWith('/v1.0/oauth2/accessToken') ? onToken() : onGateway()
  }) as typeof fetch
  return { fetchFn, calls }
}

describe('dingding connect verification and saving', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function setup() {
    const dir = mkdtempSync(join(tmpdir(), 'dingding-setup-'))
    dirs.push(dir)
    const bots: Bot[] = [makeTestBot({ id: 'bot-scout', name: 'Scout' })]
    const credentialStore = new DingdingCredentialStore(defaultDingdingCredentialStorePath(dir))
    const host = new HostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => null,
      host: (() => ({})) as unknown as DingdingHostServiceDeps['host'],
      credentialStore
    } satisfies DingdingHostServiceDeps)
    const updateBot = async (
      botId: string,
      updater: (saved: Bot) => { dingdingApps: NonNullable<Bot['dingdingApps']> }
    ): Promise<unknown> => {
      const index = bots.findIndex((bot) => bot.id === botId)
      if (index === -1) {
        throw new Error('bot_not_found')
      }
      bots[index] = { ...bots[index]!, ...updater(bots[index]!) }
      return bots[index]
    }
    return { dir, bots, credentialStore, host: host as DingdingHostService, updateBot }
  }

  it('validates AppKey/AppSecret(/robotCode), saves the app locally and adds a zero-secret bot record', async () => {
    const { bots, credentialStore, host, updateBot } = setup()
    const { fetchFn, calls } = fakeFetch(
      () => jsonResponse({ accessToken: 'token-1', expireIn: 7200 }),
      () => jsonResponse({ endpoint: 'wss://api.dingtalk.com/connect', ticket: 'ticket-1' })
    )

    const result = await connectDingdingManual(
      host,
      { botId: 'bot-scout', appKey: 'ding-key-1', appSecret: SECRET },
      { getBots: () => bots, updateBot, fetchFn }
    )

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.appKey).toBe('ding-key-1')
      expect(result.value.robotCode).toBe('ding-key-1')
      expect(result.value.botId).toBe('bot-scout')
    }
    expect(calls).toHaveLength(2)
    expect(calls[0]!.url).toContain('/v1.0/oauth2/accessToken')
    expect(calls[0]!.body).toEqual({ appKey: 'ding-key-1', appSecret: SECRET })
    expect(calls[1]!.url).toContain('/v1.0/gateway/connections/open')
    expect(calls[1]!.body).toMatchObject({
      clientId: 'ding-key-1',
      clientSecret: SECRET,
      subscriptions: [
        { topic: '/v1.0/im/bot/messages/get', type: 'kCallback' },
        { topic: '/v1.0/card/instances/callback', type: 'kCallback' }
      ]
    })

    expect((await credentialStore.getApp('ding-key-1'))?.appSecret).toBe(SECRET)
    const record = bots[0]!.dingdingApps
    expect(record).toEqual([{ appKey: 'ding-key-1', robotCode: 'ding-key-1' }])
    expect(JSON.stringify(record)).not.toContain(SECRET)
    expect(JSON.stringify(bots[0])).not.toContain(SECRET)
  })

  it('keeps the supplied robotCode and a readable DingTalk code/message on failure, never the secret', async () => {
    const { bots, credentialStore, host, updateBot } = setup()
    const { fetchFn } = fakeFetch(
      () =>
        jsonResponse(
          { code: 'InvalidAppKey', message: `不合法的AppKey或AppSecret (${SECRET})` },
          400
        ),
      () => jsonResponse({})
    )

    const result = await connectDingdingManual(
      host,
      { botId: 'bot-scout', appKey: 'ding-key-1', appSecret: SECRET, robotCode: 'robot-1' },
      { getBots: () => bots, updateBot, fetchFn }
    )

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.code).toBe('InvalidAppKey')
      expect(result.error).toContain('不合法的AppKey或AppSecret')
      expect(result.error).not.toContain(SECRET)
    }
    expect(JSON.stringify(result)).not.toContain(SECRET)
    expect(await credentialStore.getApp('ding-key-1')).toBeNull()
    expect(bots[0]!.dingdingApps).toBeUndefined()
  })

  it('fails on a Stream gateway rejection after a valid token', async () => {
    const { fetchFn } = fakeFetch(
      () => jsonResponse({ accessToken: 'token-1', expireIn: 7200 }),
      () => jsonResponse({ code: 'InvalidAuthentication', message: 'ticket rejected' }, 401)
    )

    const result = await verifyDingdingCredentials(
      { appKey: 'ding-key-1', appSecret: SECRET },
      { fetchFn }
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.code).toBe('InvalidAuthentication')
      expect(result.error).toContain('ticket rejected')
    }
  })

  it('refuses an AppKey owned by another bot before calling DingTalk', async () => {
    const { bots, host, updateBot } = setup()
    bots.push(
      makeTestBot({
        id: 'bot-other',
        dingdingApps: [{ appKey: 'ding-key-1', robotCode: 'ding-key-1' }]
      })
    )
    const fetchFn = vi.fn() as unknown as typeof fetch

    const result = await connectDingdingManual(
      host,
      { botId: 'bot-scout', appKey: 'ding-key-1', appSecret: SECRET },
      { getBots: () => bots, updateBot, fetchFn }
    )

    expect(result).toEqual({ ok: false, error: 'app_key_owned' })
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('reports request failures without echoing the secret', async () => {
    const fetchFn = (async () => {
      throw new TypeError(`connect failed for ${SECRET}`)
    }) as typeof fetch

    const result = await verifyDingdingCredentials(
      { appKey: 'ding-key-1', appSecret: SECRET },
      { fetchFn }
    )
    expect(result.ok).toBe(false)
    expect(JSON.stringify(result)).not.toContain(SECRET)
  })
})
