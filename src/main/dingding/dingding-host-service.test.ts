import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../bots/bot.test-fixture'
import { FakeDingdingWire } from './__tests__/fake-dingding-stream'
import {
  defaultDingdingCredentialStorePath,
  DingdingCredentialStore
} from './dingding-credential-store'
import { DingdingHostService } from './dingding-host-service'
import type { DingdingRoutedInbound } from './dingding-router'

const APP_KEY = 'ding-key-1'
const NOW = 1_700_000_500_000

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve()
  }
}

function payload(msgId: string): string {
  return JSON.stringify({
    conversationId: 'cid-group-1',
    conversationType: '2',
    conversationTitle: '跟单群',
    msgId,
    createAt: Math.floor(NOW / 1000),
    senderStaffId: 'staff-1',
    senderNick: '张三',
    chatbotUserId: 'bot-uid',
    robotCode: 'robot-1',
    msgtype: 'text',
    text: { content: '@跟单员 查一下今天待排程' },
    atUsers: [{ dingtalkId: 'ding-bot', staffId: 'staff-bot' }],
    isInAtList: true
  })
}

function callbackFrame(messageId: string, data: string): Record<string, unknown> {
  return {
    type: 'CALLBACK',
    headers: { messageId, topic: '/v1.0/im/bot/messages/get' },
    data
  }
}

describe('DingdingHostService Stream inbound', () => {
  const dirs: string[] = []

  afterEach(async () => {
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('starts a Stream for a saved app, routes a raw callback once, and dedups after a restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dingding-host-'))
    dirs.push(dir)
    const bots = [makeTestBot({ id: 'bot-scout', name: 'Scout' })]
    const credentialStore = new DingdingCredentialStore(defaultDingdingCredentialStorePath(dir))
    await credentialStore.saveApp({
      appKey: APP_KEY,
      appSecret: 'ding-secret-1',
      robotCode: 'robot-1',
      botId: 'bot-scout'
    })

    const wires: FakeDingdingWire[] = []
    const fetchBodies: unknown[] = []
    const fetchFn: typeof fetch = async (_input, init) => {
      fetchBodies.push(JSON.parse(String(init?.body)))
      return new Response(
        JSON.stringify({ endpoint: 'wss://api.dingtalk.com/connect', ticket: 't1' }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }
    const buildHost = (received: DingdingRoutedInbound[]) =>
      new DingdingHostService({
        userDataPath: dir,
        getBots: () => bots,
        seam: () => null,
        host: () => ({}),
        credentialStore,
        now: () => NOW,
        onAuthorizedMessage: (routed) => {
          received.push(routed)
        },
        streamClientOptions: {
          fetchFn,
          makeSocket: () => {
            const wire = new FakeDingdingWire()
            wires.push(wire)
            return wire
          },
          pingIntervalMs: 24 * 60 * 60 * 1_000
        }
      })

    const received: DingdingRoutedInbound[] = []
    const host = buildHost(received)
    await host.start()
    await vi.waitFor(() => expect(wires).toHaveLength(1))
    wires[0]!.open()
    await vi.waitFor(() => expect(host.getConnectionState(APP_KEY)).toBe('connected'))
    expect(fetchBodies).toEqual([
      {
        clientId: APP_KEY,
        clientSecret: 'ding-secret-1',
        subscriptions: [
          { topic: '/v1.0/im/bot/messages/get', type: 'kCallback' },
          { topic: '/v1.0/card/instances/callback', type: 'kCallback' }
        ],
        ua: 'orca-dingding/1'
      }
    ])
    expect(host.getConnectionState(APP_KEY)).toBe('connected')

    wires[0]!.pushFrame(callbackFrame('f1', payload('msg-1')))
    await vi.waitFor(() => expect(received).toHaveLength(1))
    expect(received[0]!.event.text).toBe('查一下今天待排程')
    expect(received[0]!.key).toEqual({ source: 'dingding', externalId: 'cid-group-1' })
    expect(received[0]!.place).toBe('跟单群')
    expect(host.getConnectionState(APP_KEY)).toBe('connected')

    wires[0]!.pushFrame(callbackFrame('f2', payload('msg-1')))
    await flushMicrotasks()
    expect(received).toHaveLength(1)

    await host.stateStore.flush({ throwOnError: true })
    host.stop()

    const afterRestart: DingdingRoutedInbound[] = []
    const host2 = buildHost(afterRestart)
    await host2.start()
    await vi.waitFor(() => expect(wires).toHaveLength(2))
    wires[1]!.open()
    await vi.waitFor(() => expect(host2.getConnectionState(APP_KEY)).toBe('connected'))
    wires[1]!.pushFrame(callbackFrame('f3', payload('msg-1')))
    await flushMicrotasks()
    expect(afterRestart).toHaveLength(0)
    host2.stop()
  })
})
