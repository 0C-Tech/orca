import { describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { ConversationKey } from '../external-conversations/external-conversation-types'
import { makeTestBot } from '../bots/bot.test-fixture'
import { DingdingBridge } from './dingding-bridge'
import type { DingdingCredential } from './dingding-credential-store'
import type { DingdingInboundMessage } from './dingding-message-parse'
import { DingdingRouter, type DingdingRoutedInbound } from './dingding-router'
import { DingdingStateStore } from './dingding-state-store'

const APP_KEY = 'ding-key-1'
const NOW = 1_700_000_500_000
const CONVERSATION_ID = 'cid-private-1'

type SeamCall = {
  kind: 'start' | 'send' | 'cancel' | 'answer'
  key: ConversationKey
  id: string
  input?: unknown
  optionId?: string
}

function fakeSeam(existing: boolean) {
  const calls: SeamCall[] = []
  const seam = {
    linkedChat: () => (existing ? { bot: { kind: 'bot' } } : null),
    start: async (_host: unknown, key: ConversationKey, id: string, input: unknown) => {
      calls.push({ kind: 'start', key, id, input })
      return { conversation: key, initial: { outcome: 'accepted' } }
    },
    send: async (_host: unknown, key: ConversationKey, id: string, input: unknown) => {
      calls.push({ kind: 'send', key, id, input })
      return { outcome: 'accepted' }
    },
    cancel: async (_host: unknown, key: ConversationKey, id: string) => {
      calls.push({ kind: 'cancel', key, id })
      return { outcome: 'accepted' }
    },
    answer: async (_host: unknown, key: ConversationKey, promptId: string, optionId: string) => {
      calls.push({ kind: 'answer', key, id: promptId, optionId })
      return { outcome: 'accepted' }
    }
  } as unknown as ExternalConversationSeam
  return { seam, calls }
}

function baseCredential(): DingdingCredential {
  return {
    appKey: APP_KEY,
    appSecret: 'ding-secret-1',
    robotCode: 'robot-1',
    botId: 'bot-scout',
    installationId: 'installation-1',
    updatedAt: '2026-12-24T00:00:00.000Z'
  }
}

function makeBridge(options: { bot?: Bot; existing?: boolean } = {}) {
  const bots: Bot[] = [
    options.bot ??
      makeTestBot({
        id: 'bot-scout',
        name: 'Scout',
        agent: 'codex',
        dingdingApps: [{ appKey: APP_KEY, robotCode: 'robot-1' }]
      })
  ]
  let credential = baseCredential()
  const stateStore = new DingdingStateStore(':memory:')
  const notices: { event: DingdingInboundMessage; text: string }[] = []
  const seam = fakeSeam(options.existing ?? false)
  const bridge = new DingdingBridge({
    getBots: () => bots,
    stateStore,
    seam: () => seam.seam,
    host: () => ({}) as ExternalConversationHost,
    updateAppMetadata: async (appKey, patch, expected) => {
      if (appKey !== credential.appKey || (expected && !expected(credential))) {
        return null
      }
      credential = { ...credential, ...patch }
      return credential
    },
    onOwnerPaired: (botId, appKey, ownerStaffId, ownerName) => {
      const bot = bots.find((candidate) => candidate.id === botId)
      if (!bot) {
        return
      }
      bot.dingdingApps = (bot.dingdingApps ?? []).map((entry) =>
        entry.appKey === appKey
          ? { ...entry, ownerStaffId, ...(ownerName ? { ownerName } : {}) }
          : entry
      )
    },
    sendNotice: async (event, text) => {
      notices.push({ event, text })
      return true
    },
    now: () => NOW
  })
  return {
    bridge,
    bots,
    notices,
    calls: seam.calls,
    store: stateStore,
    credential: () => credential
  }
}

function message(overrides: Partial<DingdingInboundMessage> = {}): DingdingInboundMessage {
  return {
    conversationId: CONVERSATION_ID,
    conversationType: '1',
    msgId: 'msg-1',
    createAt: NOW,
    senderStaffId: 'staff-1',
    senderNick: '张三',
    msgtype: 'text',
    text: '你好',
    atUsers: [],
    ...overrides
  }
}

function routed(
  app: DingdingCredential,
  overrides: Partial<DingdingInboundMessage> = {}
): DingdingRoutedInbound {
  const event = message(overrides)
  const isGroup = event.conversationType === '2'
  return {
    appKey: APP_KEY,
    app,
    event,
    key: { source: 'dingding', externalId: event.conversationId },
    place: isGroup ? '跟单群' : (event.senderNick ?? event.conversationId),
    isGroup
  }
}

describe('DingdingBridge admission', () => {
  it('pairs an owner from a DM: first reply is pair <code>, no seam call until the code is sent back', async () => {
    const t = makeBridge()
    expect(
      await t.bridge.dispatchInbound(routed(t.credential(), { text: '查一下今天待排程' }))
    ).toBeNull()
    expect(t.calls).toHaveLength(0)
    const prompt = t.notices.at(-1)?.text ?? ''
    expect(prompt).toMatch(/^pair [A-Z0-9]{6}$/)
    const code = prompt.slice('pair '.length)

    expect(
      await t.bridge.dispatchInbound(
        routed(t.credential(), { msgId: 'msg-2', text: 'pair 000000' })
      )
    ).toBeNull()
    expect(t.credential().ownerStaffId).toBeUndefined()
    expect(t.calls).toHaveLength(0)
    expect(t.notices).toHaveLength(1)

    expect(
      await t.bridge.dispatchInbound(
        routed(t.credential(), { msgId: 'msg-3', text: `pair ${code}` })
      )
    ).toBeNull()
    expect(t.calls).toHaveLength(0)
    expect(t.credential().ownerStaffId).toBe('staff-1')
    expect(t.bots[0]!.dingdingApps?.[0]?.ownerStaffId).toBe('staff-1')
    expect(t.notices.at(-1)?.text).toContain('Owner linked')

    await t.bridge.dispatchInbound(
      routed(t.credential(), { msgId: 'msg-4', text: '查一下今天待排程' })
    )
    expect(t.calls).toHaveLength(1)
    expect(t.calls[0]!.kind).toBe('start')
    expect(t.calls[0]!.key).toEqual({ source: 'dingding', externalId: CONVERSATION_ID })
    const input = t.calls[0]!.input as {
      agent: string
      prompt: string
      asker: { userId: string; name?: string; role: string }
    }
    expect(input.agent).toBe('codex')
    expect(input.prompt).toBe('查一下今天待排程')
    expect(input.asker.userId).toBe('staff-1')
    expect(input.asker.name).toBe('张三')
    expect(input.asker.role).toBe('owner')
  })

  it('answers a pending prompt only for the owner or a Who-can-ask member through seam.answer', async () => {
    const bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      dingdingApps: [{ appKey: APP_KEY, robotCode: 'robot-1', ownerStaffId: 'staff-owner' }]
    })
    const t = makeBridge({ bot })
    const prompt = { appKey: APP_KEY, externalId: 'cid-42', promptId: 'prompt-1' }
    expect(await t.bridge.answerPromptByDingding(prompt, 'opt-1', 'staff-stranger')).toBe(false)
    expect(t.calls).toHaveLength(0)
    expect(await t.bridge.answerPromptByDingding(prompt, 'opt-1', 'staff-owner')).toBe(true)
    expect(t.calls).toHaveLength(1)
    expect(t.calls[0]).toMatchObject({
      kind: 'answer',
      key: { source: 'dingding', externalId: 'cid-42' },
      id: 'prompt-1',
      optionId: 'opt-1'
    })
    bot.members.push({ id: 'staff-1', name: '张三', source: 'dingding', workspaceId: APP_KEY })
    expect(await t.bridge.answerPromptByDingding(prompt, 'opt-2', 'staff-1')).toBe(true)
    expect(t.calls).toHaveLength(2)
  })

  it('continues the same externalId through seam.send and passes senderStaffId/senderNick as the asker', async () => {
    const t = makeBridge({
      existing: true,
      bot: makeTestBot({
        id: 'bot-scout',
        name: 'Scout',
        dingdingApps: [{ appKey: APP_KEY, robotCode: 'robot-1', ownerStaffId: 'staff-1' }]
      })
    })
    await t.bridge.dispatchInbound(
      routed(t.credential(), { msgId: 'msg-2', text: '接着说', conversationId: 'cid-42' })
    )
    expect(t.calls).toHaveLength(1)
    const call = t.calls[0]!
    expect(call.kind).toBe('send')
    expect(call.key).toEqual({ source: 'dingding', externalId: 'cid-42' })
    expect(call.id).toBe('msg-2')
    const input = call.input as { text: string; asker: { userId: string; name?: string } }
    expect(input.text).toBe('接着说')
    expect(input.asker.userId).toBe('staff-1')
    expect(input.asker.name).toBe('张三')
    const link = t.store.getLink(APP_KEY, 'cid-42')
    expect(link?.senderStaffId).toBe('staff-1')
    expect(link?.conversationType).toBe('1')
  })

  it('rejects strangers without touching the seam, rate limits the notice, and honours Who-can-ask edits at once', async () => {
    const bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      dingdingApps: [{ appKey: APP_KEY, robotCode: 'robot-1', ownerStaffId: 'staff-owner' }]
    })
    const t = makeBridge({ bot })
    await t.bridge.dispatchInbound(routed(t.credential(), { msgId: 'm1' }))
    await t.bridge.dispatchInbound(routed(t.credential(), { msgId: 'm2' }))
    expect(t.calls).toHaveLength(0)
    expect(t.notices).toHaveLength(1)
    expect(t.notices[0]!.text).toContain('Only the owner or invited people can ask Scout.')

    bot.members.push({
      id: 'staff-1',
      name: '张三',
      source: 'dingding',
      workspaceId: APP_KEY
    })
    await t.bridge.dispatchInbound(routed(t.credential(), { msgId: 'm3' }))
    expect(t.calls).toHaveLength(1)

    bot.members = bot.members.filter((member) => member.id !== 'staff-1')
    await t.bridge.dispatchInbound(routed(t.credential(), { msgId: 'm4' }))
    expect(t.calls).toHaveLength(1)
  })

  it('treats group messages through the same admission: non-@ never reaches the bridge, an authorized @ does', async () => {
    const bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      dingdingApps: [{ appKey: APP_KEY, robotCode: 'robot-1', ownerStaffId: 'staff-owner' }],
      members: [{ id: 'staff-1', name: '张三', source: 'dingding', workspaceId: APP_KEY }]
    })
    const t = makeBridge({ bot })
    const store = new DingdingStateStore(':memory:')
    const router = new DingdingRouter({
      stateStore: store,
      getApp: (appKey) => (appKey === APP_KEY ? t.credential() : null),
      onAuthorizedMessage: async (entry) => {
        await t.bridge.dispatchInbound(entry)
      },
      now: () => NOW
    })
    const raw = (overrides: Record<string, unknown>) => ({
      conversationId: 'cid-group-1',
      conversationType: '2',
      conversationTitle: '跟单群',
      msgId: 'g1',
      createAt: Math.floor(NOW / 1000) - 1,
      senderStaffId: 'staff-1',
      senderNick: '张三',
      msgtype: 'text',
      text: { content: '@跟单员 查一下今天待排程' },
      atUsers: [{ dingtalkId: 'ding-bot' }],
      isInAtList: false,
      ...overrides
    })
    expect(await router.handleInbound(APP_KEY, raw({ isInAtList: false }))).toBe(false)
    expect(t.calls).toHaveLength(0)

    expect(await router.handleInbound(APP_KEY, raw({ msgId: 'g2', isInAtList: true }))).toBe(true)
    expect(t.calls).toHaveLength(1)
    expect(t.calls[0]!.key.externalId).toBe('cid-group-1')
    expect((t.calls[0]!.input as { prompt: string }).prompt).toBe('查一下今天待排程')

    const stranger = makeBridge({ bot })
    const strangerRouter = new DingdingRouter({
      stateStore: new DingdingStateStore(':memory:'),
      getApp: (appKey) => (appKey === APP_KEY ? stranger.credential() : null),
      onAuthorizedMessage: async (entry) => {
        await stranger.bridge.dispatchInbound(entry)
      },
      now: () => NOW
    })
    await strangerRouter.handleInbound(
      APP_KEY,
      raw({ msgId: 'g3', senderStaffId: 'staff-stranger', senderNick: '陌生人', isInAtList: true })
    )
    expect(stranger.calls).toHaveLength(0)
    expect(stranger.notices).toHaveLength(1)
  })

  it('stops the turn through the shared seam.cancel only for the owner or a Who-can-ask member', async () => {
    const bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      dingdingApps: [{ appKey: APP_KEY, robotCode: 'robot-1', ownerStaffId: 'staff-owner' }]
    })
    const t = makeBridge({ bot })
    expect(await t.bridge.stopByDingding(APP_KEY, 'cid-42', 'staff-stranger')).toBe(false)
    expect(t.calls).toHaveLength(0)
    expect(await t.bridge.stopByDingding(APP_KEY, 'cid-42', 'staff-owner')).toBe(true)
    expect(t.calls).toHaveLength(1)
    expect(t.calls[0]).toMatchObject({
      kind: 'cancel',
      key: { source: 'dingding', externalId: 'cid-42' }
    })
    bot.members.push({ id: 'staff-1', name: '张三', source: 'dingding', workspaceId: APP_KEY })
    expect(await t.bridge.stopByDingding(APP_KEY, 'cid-42', 'staff-1')).toBe(true)
    expect(t.calls).toHaveLength(2)
  })
})
