import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import { makeTestBot } from '../bots/bot.test-fixture'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { DingdingCredential } from './dingding-credential-store'
import type { DingdingFetchJson } from './dingding-http'
import { DingdingReplyHost } from './dingding-reply-host'
import { DingdingStateStore } from './dingding-state-store'

const APP_KEY = 'ding-key-1'
const CONVERSATION_ID = 'cid-1'
const NOW = 1_700_000_500_000
const BOT_ID = 'bot-scout'
const OWNER = 'staff-1'

type CapturedRequest = { url: string; method: string; body: unknown }

function prompt(promptId: string): ConnectorPrompt {
  return {
    kind: 'question',
    promptId,
    question: 'Pick a plan',
    options: [
      { id: 'a', label: 'Plan A' },
      { id: 'b', label: 'Plan B' }
    ],
    raisedBy: 'conversation'
  }
}

function cardCallback(outTrackId: string, userId: string, params: Record<string, string>): string {
  return JSON.stringify({
    outTrackId,
    userId,
    content: JSON.stringify({ cardPrivateData: { actionIds: [], params } })
  })
}

function createHarness() {
  const bots: Bot[] = [
    makeTestBot({
      id: BOT_ID,
      name: 'Scout',
      agent: 'codex',
      dingdingApps: [{ appKey: APP_KEY, robotCode: 'robot-1', ownerStaffId: OWNER }]
    })
  ]
  const credential: DingdingCredential = {
    appKey: APP_KEY,
    appSecret: 'ding-secret-1',
    robotCode: 'robot-1',
    botId: BOT_ID,
    updatedAt: '2026-12-24T00:00:00.000Z'
  }
  const stateStore = new DingdingStateStore(':memory:')
  stateStore.saveLink({
    appKey: APP_KEY,
    conversationId: CONVERSATION_ID,
    conversationType: '1',
    botId: BOT_ID,
    senderStaffId: OWNER,
    senderNick: '张三',
    robotCode: 'robot-1',
    lastMessageId: 'msg-in-1',
    updatedAt: NOW
  })
  const requests: CapturedRequest[] = []
  const fetchJson: DingdingFetchJson = async (request) => {
    requests.push({ url: request.url, method: request.method, body: request.body })
    if (request.url.includes('/v1.0/oauth2/accessToken')) {
      return { status: 200, body: { accessToken: 'tok', expireIn: 7200 } }
    }
    return { status: 200, body: { success: true } }
  }
  const listeners = new Set<ConversationWatchListener>()
  const answered: { promptId: string; optionId: string; actor: string }[] = []
  const cancelled: { externalId: string; actor: string }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the seam methods the card host uses.
  const seam = {
    watch: (_host: unknown, listener: ConversationWatchListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    linkedChat: () => null,
    answer: async () => ({ outcome: 'accepted' as const }),
    cancel: async () => ({ outcome: 'accepted' as const })
  } as unknown as ExternalConversationSeam
  const host = new DingdingReplyHost({
    stateStore,
    credentialStore: { getApp: async () => credential },
    apps: new Map([[APP_KEY, credential]]),
    getBots: () => bots,
    seam: () => seam,
    host: () => ({}) as never,
    replyJournal: () => null,
    now: () => NOW,
    fetchJson,
    onApiError: () => undefined,
    answerPrompt: async (ref, optionId, actorStaffId) => {
      answered.push({ promptId: ref.promptId, optionId, actor: actorStaffId })
      return true
    },
    stopTurn: async (_appKey, externalId, actorStaffId) => {
      cancelled.push({ externalId, actor: actorStaffId })
      return true
    },
    promptCardTemplateId: 'tpl-prompt'
  })
  host.startWatching()
  return {
    host,
    stateStore,
    requests,
    answered,
    cancelled,
    emit: (event: ConversationEvent) => listeners.forEach((listener) => listener(event))
  }
}

const dmPane = {
  conversation: { source: 'dingding' as const, externalId: CONVERSATION_ID },
  worktreeId: 'folder:scout',
  paneKey: 'pane:dm'
}

function cardCreates(requests: CapturedRequest[]): CapturedRequest[] {
  return requests.filter((request) => request.url.endsWith('/v1.0/card/instances/createAndDeliver'))
}

function cardUpdates(requests: CapturedRequest[]): CapturedRequest[] {
  return requests.filter((request) => request.url.endsWith('/v1.0/card/instances'))
}

describe('Dingding prompt cards', () => {
  it('posts a prompt card, answers through the seam for an authorized click, and retires it', async () => {
    const harness = createHarness()
    harness.emit({ ...dmPane, kind: 'prompt', prompt: prompt('p1') })
    await vi.waitFor(() => expect(cardCreates(harness.requests)).toHaveLength(1))

    const create = cardCreates(harness.requests)[0]!
    const body = create.body as Record<string, unknown>
    expect(body.cardTemplateId).toBe('tpl-prompt')
    expect(body.callbackType).toBe('STREAM')
    expect(body.openSpaceId).toBe(`dtv1.card//IM_ROBOT.${OWNER}`)
    const outTrackId = String(body.outTrackId)
    expect(outTrackId).toMatch(/^ddpc_/)
    const cardParamMap = (body.cardData as { cardParamMap: Record<string, string> }).cardParamMap
    expect(cardParamMap.promptId).toBe('p1')
    expect(cardParamMap.optionsJson).toContain('Plan A')

    const accepted = await harness.host.handleCardAction(
      APP_KEY,
      cardCallback(outTrackId, OWNER, { action: 'answer', optionId: 'a' })
    )
    expect(accepted).toBe(true)
    expect(harness.answered).toEqual([{ promptId: 'p1', optionId: 'a', actor: OWNER }])
    expect(harness.requests.some((request) => request.method === 'PUT')).toBe(true)
    expect(harness.stateStore.getPendingCard(outTrackId)).toBeUndefined()
  })

  it('ignores unauthorized and forged clicks without touching the seam or the card', async () => {
    const harness = createHarness()
    harness.emit({ ...dmPane, kind: 'prompt', prompt: prompt('p1') })
    await vi.waitFor(() => expect(cardCreates(harness.requests)).toHaveLength(1))
    const outTrackId = String(
      (cardCreates(harness.requests)[0]!.body as Record<string, unknown>).outTrackId
    )
    const updatesBefore = cardUpdates(harness.requests).length

    expect(
      await harness.host.handleCardAction(
        APP_KEY,
        cardCallback(outTrackId, 'staff-stranger', { action: 'answer', optionId: 'a' })
      )
    ).toBe(false)
    expect(
      await harness.host.handleCardAction(
        APP_KEY,
        cardCallback('ddpc_forged', OWNER, { action: 'answer', optionId: 'a' })
      )
    ).toBe(false)
    expect(
      await harness.host.handleCardAction(
        APP_KEY,
        cardCallback(outTrackId, OWNER, { action: 'answer', optionId: 'not-an-option' })
      )
    ).toBe(false)
    expect(harness.answered).toEqual([])
    expect(cardUpdates(harness.requests)).toHaveLength(updatesBefore)
    expect(harness.stateStore.getPendingCard(outTrackId)).toBeDefined()
  })

  it('retires a prompt card on answer, on the next prompt and on turn end', async () => {
    const harness = createHarness()
    harness.emit({ ...dmPane, kind: 'prompt', prompt: prompt('p1') })
    await vi.waitFor(() => expect(cardCreates(harness.requests)).toHaveLength(1))
    const firstId = String(
      (cardCreates(harness.requests)[0]!.body as Record<string, unknown>).outTrackId
    )

    harness.emit({
      ...dmPane,
      kind: 'prompt',
      prompt: prompt('p1'),
      answered: true,
      answeredWith: 'Plan A'
    })
    await vi.waitFor(() => expect(cardUpdates(harness.requests)).toHaveLength(1))
    expect(harness.stateStore.getPendingCard(firstId)).toBeUndefined()

    harness.emit({ ...dmPane, kind: 'prompt', prompt: prompt('p2') })
    await vi.waitFor(() => expect(cardCreates(harness.requests)).toHaveLength(2))
    harness.emit({ ...dmPane, kind: 'prompt', prompt: prompt('p3') })
    await vi.waitFor(() => expect(cardCreates(harness.requests)).toHaveLength(3))
    expect(cardUpdates(harness.requests).length).toBeGreaterThanOrEqual(2)

    harness.emit({
      ...dmPane,
      kind: 'turn-ended',
      turnId: null,
      stopReason: null,
      at: NOW
    })
    await vi.waitFor(() => expect(cardUpdates(harness.requests).length).toBeGreaterThanOrEqual(3))
  })

  it('adds and recalls the Thinking reaction around a delivered turn', async () => {
    const harness = createHarness()
    harness.emit({ ...dmPane, kind: 'turn-started', at: NOW, deliveryId: 'msg-in-1' })
    await vi.waitFor(() =>
      expect(
        harness.requests.some((request) => request.url.endsWith('/v1.0/robot/emotion/reply'))
      ).toBe(true)
    )
    const reply = harness.requests.find((request) =>
      request.url.endsWith('/v1.0/robot/emotion/reply')
    )!
    expect(reply.body).toMatchObject({
      robotCode: 'robot-1',
      openMsgId: 'msg-in-1',
      openConversationId: CONVERSATION_ID,
      emotionName: '🤔Thinking'
    })

    harness.emit({
      ...dmPane,
      kind: 'turn-ended',
      turnId: NOW,
      stopReason: 'success',
      at: NOW
    })
    await vi.waitFor(() =>
      expect(
        harness.requests.some((request) => request.url.endsWith('/v1.0/robot/emotion/recall'))
      ).toBe(true)
    )
  })

  it('stops the conversation through the shared cancel on a card Stop tap', async () => {
    const harness = createHarness()
    harness.emit({ ...dmPane, kind: 'prompt', prompt: prompt('p1') })
    await vi.waitFor(() => expect(cardCreates(harness.requests)).toHaveLength(1))
    const outTrackId = String(
      (cardCreates(harness.requests)[0]!.body as Record<string, unknown>).outTrackId
    )
    expect(
      await harness.host.handleCardAction(
        APP_KEY,
        cardCallback(outTrackId, OWNER, { action: 'stop' })
      )
    ).toBe(true)
    expect(harness.cancelled).toEqual([{ externalId: CONVERSATION_ID, actor: OWNER }])
  })
})
