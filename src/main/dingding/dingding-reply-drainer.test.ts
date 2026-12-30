import { describe, expect, it } from 'vitest'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { DingdingAccessTokenCache } from './dingding-access-token'
import { dingdingReplyAccount } from '../external-conversations/dingding-addressing'
import type { DingdingFetchJson } from './dingding-http'
import { DingdingReplyDrainer } from './dingding-reply-drainer'
import {
  DINGDING_PROACTIVE_GROUP_PATH,
  DINGDING_PROACTIVE_SINGLE_PATH,
  DingdingRestClient
} from './dingding-rest-client'
import { DingdingStateStore } from './dingding-state-store'

const APP = 'dingding-app-key'
const NOW = 1_700_000_000_000
const WEBHOOK = 'https://oapi.dingtalk.com/robot/sendBySession?session=secret-session'

type Recorded = { url: string; body?: unknown; headers?: Record<string, string>; ok?: boolean }

function answeredRow(
  index: number,
  externalId: string,
  prose: string,
  answerDeliveryId = `a${index}`
): JournalConnectorReplyRow {
  const deliveryId = `d${String(index).padStart(4, '0')}`
  return {
    account: dingdingReplyAccount(externalId),
    deliveryId,
    conversation: { source: 'dingding', externalId },
    sessionId: 's1',
    epoch: 'e1',
    messageId: `m${index}`,
    queued: false,
    fill: { outcome: 'answered', answerDeliveryId, prose, filledAt: NOW }
  }
}

function makeJournal(owed: JournalConnectorReplyRow[]) {
  const sent = new Set<string>()
  const journal: ConnectorReplyJournal = {
    read: async () => [],
    readOwed: async (account, after, limit) =>
      owed
        .filter((row) => row.account === account && !sent.has(row.deliveryId))
        .filter((row) => after === null || row.deliveryId > after)
        .slice(0, limit),
    fillOutcomes: async () => true,
    sent: async (keys) => {
      keys.forEach((key) => sent.add(key.deliveryId))
    }
  }
  return { journal, sent }
}

function createHarness(
  owed: JournalConnectorReplyRow[],
  options: {
    store?: DingdingStateStore
    apiResponder?: (
      request: Recorded,
      call: number
    ) => { status: number; body: unknown } | undefined
    now?: () => number
    retryBaseMs?: number
  } = {}
) {
  const store = options.store ?? new DingdingStateStore(':memory:')
  const { journal, sent } = makeJournal(owed)
  const requests: Recorded[] = []
  let apiCalls = 0
  const fetchJson: DingdingFetchJson = async (request) => {
    const recorded: Recorded = {
      url: request.url,
      body: request.body,
      ...(request.headers ? { headers: request.headers } : {})
    }
    requests.push(recorded)
    if (request.url.includes('/oauth2/accessToken')) {
      return { status: 200, body: { accessToken: 'tok-1', expireIn: 7_200 } }
    }
    apiCalls += 1
    const response = options.apiResponder?.(recorded, apiCalls) ?? { status: 200, body: {} }
    recorded.ok = response.status >= 200 && response.status < 300
    return response
  }
  const now = options.now ?? (() => NOW)
  const tokenCache = new DingdingAccessTokenCache({
    getAppSecret: async () => 'app-secret',
    fetchJson,
    now
  })
  const client = new DingdingRestClient({ appKey: APP, tokenCache, fetchJson, now })
  const drainer = new DingdingReplyDrainer({
    stateStore: store,
    getClient: () => client,
    listAppKeys: () => [APP],
    replyJournal: () => journal,
    getBotNameForApp: () => 'Scout',
    now,
    retryBaseMs: options.retryBaseMs ?? 60_000
  })
  const apiSends = () => requests.filter((request) => !request.url.includes('/oauth2/accessToken'))
  return { drainer, store, journal, sent, requests, apiSends, restore: () => drainer.stop() }
}

function saveLink(
  store: DingdingStateStore,
  overrides: Partial<Parameters<DingdingStateStore['saveLink']>[0]> = {}
) {
  store.saveLink({
    appKey: APP,
    conversationId: 'cid-1',
    conversationType: '1',
    botId: 'bot-1',
    senderStaffId: 'staff-1',
    robotCode: 'robot-1',
    sessionWebhook: WEBHOOK,
    sessionWebhookExpiredTime: NOW + 10 * 60_000,
    updatedAt: NOW,
    ...overrides
  })
}

describe('DingdingReplyDrainer', () => {
  it('prefers a fresh sessionWebhook and sends markdown once', async () => {
    const h = createHarness([answeredRow(1, 'cid-1', '**hello**')])
    saveLink(h.store)
    await h.drainer.drain(APP)
    expect(h.apiSends()).toHaveLength(1)
    expect(h.apiSends()[0]!.url).toBe(WEBHOOK)
    expect(h.apiSends()[0]!.body).toEqual({
      msgtype: 'markdown',
      markdown: { title: '回复', text: '**hello**' }
    })
    expect(h.sent.has('d0001')).toBe(true)

    await h.drainer.drain(APP)
    expect(h.apiSends()).toHaveLength(1)
    h.restore()
  })

  it('falls back to the proactive direct API when the sessionWebhook has expired', async () => {
    const h = createHarness([answeredRow(1, 'cid-1', 'hello direct')])
    saveLink(h.store, { sessionWebhookExpiredTime: NOW + 10_000 })
    await h.drainer.drain(APP)
    expect(h.apiSends()).toHaveLength(1)
    const send = h.apiSends()[0]!
    expect(send.url).toContain(DINGDING_PROACTIVE_SINGLE_PATH)
    expect(send.body).toMatchObject({
      robotCode: 'robot-1',
      userIds: ['staff-1'],
      msgKey: 'sampleMarkdown'
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test inspects the fake request body shaped by the production client.
    expect(JSON.parse((send.body as { msgParam: string }).msgParam).text).toBe('hello direct')
    h.restore()
  })

  it('uses the proactive group API with openConversationId and robotCode for a group link', async () => {
    const h = createHarness([answeredRow(1, 'cid-group-1', 'hello group')])
    saveLink(h.store, {
      conversationId: 'cid-group-1',
      conversationType: '2',
      sessionWebhookExpiredTime: NOW - 1
    })
    await h.drainer.drain(APP)
    const send = h.apiSends()[0]!
    expect(send.url).toContain(DINGDING_PROACTIVE_GROUP_PATH)
    expect(send.body).toMatchObject({
      robotCode: 'robot-1',
      openConversationId: 'cid-group-1',
      msgKey: 'sampleMarkdown'
    })
    h.restore()
  })

  it('splits a long answer into ordered markdown parts without losing or truncating text', async () => {
    const url = `https://example.com/orders/${'8'.repeat(120)}`
    const prose = `${'段落'.repeat(1_000)}\n\n${url}\n${'结尾'.repeat(800)}`
    const h = createHarness([answeredRow(1, 'cid-1', prose)])
    saveLink(h.store)
    await h.drainer.drain(APP)
    const sends = h.apiSends()
    expect(sends.length).toBeGreaterThan(1)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test inspects the fake request body shaped by the production client.
    const texts = sends.map((send) => (send.body as { markdown: { text: string } }).markdown.text)
    expect(texts.join('')).toBe(prose.trimEnd())
    expect(texts.some((text) => text.includes(url))).toBe(true)
    expect(h.sent.has('d0001')).toBe(true)
    h.restore()
  })

  it('resends a failed part without duplicating the parts already accepted', async () => {
    const prose = `${'甲'.repeat(4_000)}\n${'乙'.repeat(100)}`
    let failSecond = true
    const h = createHarness([answeredRow(1, 'cid-1', prose)], {
      apiResponder: (_request, call) => {
        if (call === 2 && failSecond) {
          return { status: 500, body: { code: 'ServerError', message: 'boom' } }
        }
        return undefined
      }
    })
    saveLink(h.store, { sessionWebhookExpiredTime: NOW - 1 })
    await h.drainer.drain(APP)
    expect(h.sent.has('d0001')).toBe(false)
    const firstRun = h.apiSends().length
    expect(firstRun).toBe(2)

    failSecond = false
    await h.drainer.drain(APP)
    const allTexts = h
      .apiSends()
      .filter((send) => send.ok !== false)
      .map((send) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test inspects the fake request body shaped by the production client.
        const body = send.body as { msgParam?: string; markdown?: { text: string } }
        return body.markdown ? body.markdown.text : JSON.parse(body.msgParam!).text
      })
    expect(allTexts.join('')).toBe(prose.trimEnd())
    expect(h.sent.has('d0001')).toBe(true)
    h.restore()
  })

  it('skips an empty/silent outcome and never sends an empty message', async () => {
    const quiet: JournalConnectorReplyRow = {
      ...answeredRow(1, 'cid-1', ''),
      fill: { outcome: 'quiet', answerDeliveryId: 'a1', filledAt: NOW }
    }
    const h = createHarness([quiet])
    saveLink(h.store)
    await h.drainer.drain(APP)
    expect(h.apiSends()).toHaveLength(0)
    expect(h.sent.has('d0001')).toBe(true)
    h.restore()
  })

  it('does not send a row whose conversation has no persisted link', async () => {
    const h = createHarness([answeredRow(1, 'cid-nolink', 'hello')])
    saveLink(h.store)
    await h.drainer.drain(APP)
    expect(h.apiSends()).toHaveLength(0)
    expect(h.sent.size).toBe(0)
    h.restore()
  })
})
