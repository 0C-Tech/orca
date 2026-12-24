import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { DingdingCredential } from './dingding-credential-store'
import {
  DINGDING_OLD_MESSAGE_MS,
  DingdingRouter,
  dingdingConversationKey,
  dingdingPlaceText,
  type DingdingRoutedInbound
} from './dingding-router'
import { DingdingStateStore } from './dingding-state-store'

const APP_KEY = 'ding-key-1'
const BOT_USER_ID = 'bot-uid'
const NOW = 1_700_000_500_000

const credential: DingdingCredential = {
  appKey: APP_KEY,
  appSecret: 'ding-secret-1',
  robotCode: 'robot-1',
  botId: 'bot-scout',
  updatedAt: '2026-12-24T00:00:00.000Z'
}

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    conversationId: 'cid-group-1',
    conversationType: '2',
    conversationTitle: '跟单群',
    msgId: 'msg-1',
    createAt: Math.floor(NOW / 1000) - 1,
    senderStaffId: 'staff-1',
    senderNick: '张三',
    chatbotUserId: BOT_USER_ID,
    msgtype: 'text',
    text: { content: '你好' },
    atUsers: [{ dingtalkId: 'ding-bot', staffId: 'staff-bot' }],
    isInAtList: true,
    ...overrides
  }
}

describe('DingdingRouter', () => {
  const dirs: string[] = []
  const stores: DingdingStateStore[] = []

  afterEach(async () => {
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  function memoryRouter() {
    const stateStore = new DingdingStateStore(':memory:')
    stores.push(stateStore)
    const routed: DingdingRoutedInbound[] = []
    const router = new DingdingRouter({
      stateStore,
      getApp: (appKey) => (appKey === APP_KEY ? credential : null),
      onAuthorizedMessage: (entry) => {
        routed.push(entry)
      },
      now: () => NOW
    })
    return { router, routed, stateStore }
  }

  it('ignores unaddressed group messages and strips the @mention from addressed ones', async () => {
    const { router, routed } = memoryRouter()
    expect(await router.handleInbound(APP_KEY, payload({ isInAtList: false }))).toBe(false)
    expect(routed).toHaveLength(0)

    const addressed = await router.handleInbound(
      APP_KEY,
      payload({
        msgId: 'msg-2',
        text: { content: '@跟单员 查一下今天待排程' },
        isInAtList: true
      })
    )
    expect(addressed).toBe(true)
    expect(routed).toHaveLength(1)
    expect(routed[0]!.event.text).toBe('查一下今天待排程')
    expect(routed[0]!.key).toEqual({ source: 'dingding', externalId: 'cid-group-1' })
    expect(routed[0]!.place).toBe('跟单群')
    expect(routed[0]!.isGroup).toBe(true)
    expect(routed[0]!.app.appKey).toBe(APP_KEY)
  })

  it('maps a DM to the same conversationId identity and falls back to the sender name as place', async () => {
    const { router, routed } = memoryRouter()
    const ok = await router.handleInbound(
      APP_KEY,
      payload({
        conversationId: 'cid-dm-1',
        conversationType: '1',
        conversationTitle: undefined,
        isInAtList: false,
        text: { content: '查一下今天待排程' }
      })
    )
    expect(ok).toBe(true)
    expect(routed[0]!.key).toEqual({ source: 'dingding', externalId: 'cid-dm-1' })
    expect(routed[0]!.place).toBe('张三')
    expect(routed[0]!.isGroup).toBe(false)
    expect(dingdingConversationKey('cid-dm-1')).toEqual({
      source: 'dingding',
      externalId: 'cid-dm-1'
    })
    expect(dingdingPlaceText('跟单群')).toBe('钉钉会话「跟单群」')
  })

  it('keeps the same externalId for follow-ups in one conversation (no thread)', async () => {
    const { router, routed } = memoryRouter()
    await router.handleInbound(APP_KEY, payload({ msgId: 'msg-1' }))
    await router.handleInbound(APP_KEY, payload({ msgId: 'msg-2', text: { content: '继续' } }))
    expect(routed.map((entry) => entry.key)).toEqual([
      { source: 'dingding', externalId: 'cid-group-1' },
      { source: 'dingding', externalId: 'cid-group-1' }
    ])
  })

  it('deduplicates a msgId even after the state was reloaded from disk', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dingding-router-'))
    dirs.push(dir)
    const file = join(dir, 'dingding-state.json')
    const build = async () => {
      const stateStore = new DingdingStateStore(file)
      stores.push(stateStore)
      await stateStore.load()
      const routed: DingdingRoutedInbound[] = []
      const router = new DingdingRouter({
        stateStore,
        getApp: () => credential,
        onAuthorizedMessage: (entry) => {
          routed.push(entry)
        },
        now: () => NOW
      })
      return { router, routed, stateStore }
    }

    const first = await build()
    expect(await first.router.handleInbound(APP_KEY, payload())).toBe(true)
    expect(await first.router.handleInbound(APP_KEY, payload())).toBe(false)
    expect(first.routed).toHaveLength(1)
    await first.stateStore.flush({ throwOnError: true })

    const second = await build()
    expect(await second.router.handleInbound(APP_KEY, payload())).toBe(false)
    expect(second.routed).toHaveLength(0)
  })

  it('drops old createAt messages, empty sender ids, the bot itself and empty content', async () => {
    const { router, routed } = memoryRouter()
    const old = await router.handleInbound(
      APP_KEY,
      payload({ msgId: 'old-1', createAt: NOW - DINGDING_OLD_MESSAGE_MS - 1 })
    )
    expect(old).toBe(false)
    expect(
      await router.handleInbound(APP_KEY, payload({ msgId: 'empty-sender', senderStaffId: '' }))
    ).toBe(false)
    expect(
      await router.handleInbound(APP_KEY, payload({ msgId: 'self', senderStaffId: BOT_USER_ID }))
    ).toBe(false)
    expect(
      await router.handleInbound(APP_KEY, payload({ msgId: 'blank', text: { content: '   ' } }))
    ).toBe(false)
    expect(
      await router.handleInbound(
        APP_KEY,
        payload({ msgId: 'only-at', text: { content: '@跟单员   ' } })
      )
    ).toBe(false)
    expect(routed).toHaveLength(0)
  })
})
