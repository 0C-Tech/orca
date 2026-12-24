import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { DingdingBridge } from './dingding-bridge'
import type { DingdingCredential } from './dingding-credential-store'
import { listDingdingAttachments } from './dingding-attachments'
import { parseDingdingBotMessage } from './dingding-message-parse'
import { DingdingRouter } from './dingding-router'
import { DingdingStateStore } from './dingding-state-store'

const APP_KEY = 'ding-key-1'
const NOW = 1_700_000_500_000
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(24).fill(7)])

function rawCallback(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    conversationId: 'cid-private-1',
    conversationType: '1',
    msgId: 'msg-pic-1',
    createAt: Math.floor(NOW / 1000),
    senderStaffId: 'staff-1',
    senderNick: '张三',
    robotCode: 'robot-1',
    msgtype: 'picture',
    content: { downloadCode: 'code-1', fileName: 'shot.png' },
    text: {},
    atUsers: [],
    ...overrides
  }
}

describe('listDingdingAttachments', () => {
  it('maps picture, file and richText picture nodes, skipping entries without a download code', () => {
    expect(listDingdingAttachments(rawCallback())).toEqual([
      { key: 'code-1', name: 'shot.png', kind: 'image' }
    ])
    expect(
      listDingdingAttachments(
        rawCallback({
          msgtype: 'file',
          content: { downloadCode: 'code-2', fileName: 'report.pdf', sizeBytes: 12 }
        })
      )
    ).toEqual([{ key: 'code-2', name: 'report.pdf', kind: 'file', sizeBytes: 12 }])
    expect(listDingdingAttachments(rawCallback({ content: {} }))).toEqual([])
    expect(
      listDingdingAttachments(
        rawCallback({
          msgtype: 'richText',
          content: {
            richText: [
              { text: '看图' },
              { pictureDownloadCode: 'code-3' },
              { text: '还有' },
              { pictureDownloadCode: 'code-4' },
              { downloadCode: '' }
            ]
          }
        })
      )
    ).toEqual([
      { key: 'code-3', name: 'image', kind: 'image' },
      { key: 'code-4', name: 'image', kind: 'image' }
    ])
  })

  it('parses an attachment-only callback without text and keeps the attachment list', () => {
    const parsed = parseDingdingBotMessage(rawCallback())
    expect(parsed?.msgtype).toBe('picture')
    expect(parsed?.text).toBe('')
    expect(parsed?.attachments).toEqual([{ key: 'code-1', name: 'shot.png', kind: 'image' }])
    expect(parseDingdingBotMessage(rawCallback({ msgtype: 'picture', content: {} }))).toBeNull()
  })
})

function makeBridge(store: AgentSessionAttachmentStore | null) {
  const bots: Bot[] = [
    makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      agent: 'codex',
      dingdingApps: [{ appKey: APP_KEY, robotCode: 'robot-1', ownerStaffId: 'staff-1' }]
    })
  ]
  const deliveries: { text: string; images?: readonly string[] }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam implements the start/send surface used here.
  const seam = {
    linkedChat: () => null,
    start: async (
      _host: unknown,
      _key: unknown,
      _id: string,
      input: { prompt: string; images?: readonly string[] }
    ) => {
      deliveries.push({ text: input.prompt, images: input.images })
      return { conversation: {}, initial: { outcome: 'accepted' as const } }
    },
    send: async () => ({ outcome: 'accepted' as const }),
    cancel: async () => ({ outcome: 'accepted' as const }),
    answer: async () => ({ outcome: 'accepted' as const })
  } as unknown as ExternalConversationSeam
  const notices: string[] = []
  const downloads: { appKey: string; robotCode: string; downloadCode: string }[] = []
  const credential: DingdingCredential = {
    appKey: APP_KEY,
    appSecret: 'ding-secret-1',
    robotCode: 'robot-1',
    botId: 'bot-scout',
    installationId: 'installation-1',
    updatedAt: '2026-12-24T00:00:00.000Z',
    ownerStaffId: 'staff-1'
  }
  const fetchFn: typeof fetch = async (url) => {
    if (String(url).includes('broken')) {
      return new Response('nope', { status: 403 })
    }
    return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } })
  }
  const bridge = new DingdingBridge({
    getBots: () => bots,
    stateStore: new DingdingStateStore(':memory:'),
    seam: () => seam,
    host: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only chat.ensure is exercised to initialize the attachment store.
      (store ? { chat: { ensure: async () => store } } : {}) as unknown as ExternalConversationHost,
    updateAppMetadata: async () => credential,
    sendNotice: async (_event, text) => {
      notices.push(text)
      return true
    },
    downloadMessageFile: async (appKey, robotCode, downloadCode) => {
      downloads.push({ appKey, robotCode, downloadCode })
      return downloadCode === 'broken' ? 'https://files.example/broken' : 'https://files.example/ok'
    },
    fetchFn,
    now: () => NOW
  })
  return { bridge, deliveries, notices, downloads }
}

async function routedEvent(raw: Record<string, unknown>) {
  const event = parseDingdingBotMessage(raw)
  if (!event) {
    throw new Error('test payload did not parse')
  }
  return {
    appKey: APP_KEY,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the literal carries every field of DingdingCredential.
    app: {
      appKey: APP_KEY,
      appSecret: 'ding-secret-1',
      robotCode: 'robot-1',
      botId: 'bot-scout',
      installationId: 'installation-1',
      updatedAt: '2026-12-24T00:00:00.000Z',
      ownerStaffId: 'staff-1'
    } as DingdingCredential,
    event,
    key: { source: 'dingding' as const, externalId: event.conversationId },
    place: '张三',
    isGroup: false
  }
}

describe('DingdingBridge inbound attachments', () => {
  const dirs: string[] = []
  afterEach(async () => {
    setAgentSessionAttachmentStore(null)
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('downloads a picture through messageFiles/download and passes it as an inline image', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dingding-attach-'))
    dirs.push(dir)
    const store = new AgentSessionAttachmentStore(dir, { hasSession: () => true })
    setAgentSessionAttachmentStore(store)
    const t = makeBridge(store)

    await t.bridge.dispatchInbound(await routedEvent(rawCallback()))

    expect(t.downloads).toEqual([{ appKey: APP_KEY, robotCode: 'robot-1', downloadCode: 'code-1' }])
    expect(t.deliveries).toHaveLength(1)
    expect(t.deliveries[0]!.images).toHaveLength(1)
    expect(t.deliveries[0]!.text).toContain('[image: shot.png (image/png')
    expect(t.notices).toEqual([])
  })

  it('keeps the text turn when a download fails and reports the shared notice', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dingding-attach-'))
    dirs.push(dir)
    const store = new AgentSessionAttachmentStore(dir, { hasSession: () => true })
    setAgentSessionAttachmentStore(store)
    const t = makeBridge(store)

    await t.bridge.dispatchInbound(
      await routedEvent(
        rawCallback({
          msgtype: 'richText',
          content: {
            richText: [{ text: '帮我看这个' }, { pictureDownloadCode: 'broken' }]
          }
        })
      )
    )

    expect(t.deliveries).toHaveLength(1)
    expect(t.deliveries[0]!.text).toContain('帮我看这个')
    expect(t.deliveries[0]!.text).toContain('not attached')
    expect(t.deliveries[0]!.images).toBeUndefined()
    expect(t.notices.join('\n')).toMatch(/Could not|Skipped/)

    await t.bridge.dispatchInbound(
      await routedEvent(
        rawCallback({
          msgId: 'msg-text-2',
          msgtype: 'text',
          content: undefined,
          text: { content: '纯文本还能用' }
        })
      )
    )
    expect(t.deliveries).toHaveLength(2)
    expect(t.deliveries[1]!.text).toBe('纯文本还能用')
  })

  it('lets an attachment-only callback through the router instead of dropping it for empty text', async () => {
    const stateStore = new DingdingStateStore(':memory:')
    const seen: string[] = []
    const router = new DingdingRouter({
      stateStore,
      getApp: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the literal carries every field of DingdingCredential.
        ({
          appKey: APP_KEY,
          appSecret: 's',
          robotCode: 'robot-1',
          botId: 'bot-scout',
          installationId: 'i',
          updatedAt: '2026-12-24T00:00:00.000Z'
        }) as DingdingCredential,
      onAuthorizedMessage: (routed) => {
        seen.push(routed.event.msgtype)
      },
      now: () => NOW
    })
    expect(await router.handleInbound(APP_KEY, rawCallback())).toBe(true)
    expect(seen).toEqual(['picture'])
    expect(
      await router.handleInbound(
        APP_KEY,
        rawCallback({ msgId: 'msg-2', msgtype: 'picture', content: {} })
      )
    ).toBe(false)
  })
})
