import { describe, expect, it } from 'vitest'
import {
  BOT_DINGDING_OFF,
  DINGDING_API_BASE,
  DINGDING_BOT_MESSAGE_TOPIC,
  DINGDING_TOKEN_PATH,
  maskDingdingAppKey
} from './connector-bot-dingding-contract'
import { BotSchema, botDingdingApps, botHasWakeConnection } from './bot-types'
import { botLinkOwners, stampBotLinkOwners } from './bot-link-owners'
import {
  botConnectedChatApps,
  botResultApps,
  isLocalChatAppSource
} from './connectors/chat-app-registry'
import { applyBotUpdates } from './rpc-contract/bots-params'
import { BotUpdate } from './rpc-contract/bots-lifecycle-params'
import { BotDingdingConnectManual } from './rpc-contract/bots-connector-setup-params'
import { CONNECTOR_SOURCES, conversationPlaceText } from './connectors/external-conversation-link'

function baseBotRecord() {
  return {
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local' as const,
    folder: 'scout',
    folderWorkspaceId: 'folder:scout',
    agent: 'claude' as const,
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1
  }
}

describe('DingTalk contracts and bot schema', () => {
  it('registers dingding as a connector source with a threadless place text', () => {
    expect(CONNECTOR_SOURCES).toContain('dingding')
    expect(conversationPlaceText({ source: 'dingding', place: '品控群' })).toBe(
      '钉钉会话「品控群」'
    )
    expect(conversationPlaceText({ source: 'dingding' })).toBe(
      'the 钉钉 conversation that woke you'
    )
    expect(BOT_DINGDING_OFF).toBe('dingding_off')
    expect(DINGDING_API_BASE).toBe('https://api.dingtalk.com')
    expect(DINGDING_TOKEN_PATH).toBe('/v1.0/oauth2/accessToken')
    expect(DINGDING_BOT_MESSAGE_TOPIC).toBe('/v1.0/im/bot/messages/get')
  })

  it('masks an AppKey for logs, keeping only its first and last four characters', () => {
    expect(maskDingdingAppKey('ding1234567890abcdef')).toBe('ding****cdef')
    expect(maskDingdingAppKey('ding1234567890abcdef')).not.toContain('1234567890')
  })

  it('keeps legacy bots valid and stores several dingdingApps without any secret', () => {
    const legacy = BotSchema.parse(baseBotRecord())
    expect(legacy.dingdingApps).toBeUndefined()
    expect(botDingdingApps(legacy)).toEqual([])

    const withApps = BotSchema.parse({
      ...baseBotRecord(),
      dingdingApps: [
        { appKey: 'ding-key-1', robotCode: 'ding-key-1', botName: 'Scout' },
        { appKey: 'ding-key-2', robotCode: 'robot-2', appName: '品控机器人' }
      ]
    })
    expect(botDingdingApps(withApps)).toHaveLength(2)
    expect(botDingdingApps(withApps)[1]?.robotCode).toBe('robot-2')
    expect(JSON.stringify(withApps.dingdingApps)).not.toMatch(/appSecret|app_secret/i)

    const malformed = BotSchema.parse({
      ...baseBotRecord(),
      dingdingApps: [{ appKey: '', robotCode: 'r' }]
    })
    expect(malformed.dingdingApps).toBeUndefined()
  })

  it('prunes DingTalk Who can ask members when their app is removed and stamps link owners', () => {
    const existing = BotSchema.parse({
      ...baseBotRecord(),
      dingdingApps: [
        { appKey: 'ding-key-1', robotCode: 'ding-key-1' },
        { appKey: 'ding-key-2', robotCode: 'ding-key-2' }
      ],
      members: [
        { id: 'staff1', name: 'Sam', source: 'dingding', workspaceId: 'ding-key-1' },
        { id: 'staff2', name: 'Lin', source: 'dingding', workspaceId: 'ding-key-2' },
        { id: 'U123', name: 'Pat', source: 'slack', workspaceId: 'T1' }
      ]
    })

    const updated = applyBotUpdates(existing, {
      dingdingApps: [{ appKey: 'ding-key-2', robotCode: 'ding-key-2' }]
    })
    expect(updated.members).toEqual([
      { id: 'staff2', name: 'Lin', source: 'dingding', workspaceId: 'ding-key-2' },
      { id: 'U123', name: 'Pat', source: 'slack', workspaceId: 'T1' }
    ])
    expect(botDingdingApps(updated)).toHaveLength(1)

    const stamped = stampBotLinkOwners(existing, updated, () => 'orca_user_1')
    expect(botDingdingApps(stamped)[0]?.ownerUserId).toBe('orca_user_1')
    // Its persisted owner never makes a local conversation a cloud link or a results target.
    expect(botLinkOwners(stamped)).toEqual([])
    expect(botConnectedChatApps(stamped)).toEqual(['dingding'])
    expect(isLocalChatAppSource('dingding')).toBe(true)
    expect(botResultApps(stamped)).toEqual([])
    expect(botHasWakeConnection(stamped)).toBe(true)
    expect(botHasWakeConnection(applyBotUpdates(stamped, { dingdingApps: [] }))).toBe(false)
  })

  it('validates DingTalk connect/update RPC params at the shared boundary', () => {
    const parsed = BotDingdingConnectManual.parse({
      botId: 'bot-scout',
      appKey: '  ding-key-1 ',
      appSecret: ' s3cret ',
      robotCode: 'robot-1'
    })
    expect(parsed.appKey).toBe('ding-key-1')
    expect(parsed.robotCode).toBe('robot-1')
    expect(
      BotDingdingConnectManual.safeParse({ botId: 'bot-scout', appKey: '', appSecret: 'x' }).success
    ).toBe(false)

    const update = BotUpdate.parse({
      botId: 'bot-scout',
      updates: { dingdingApps: [{ appKey: 'ding-key-1', robotCode: 'ding-key-1' }] }
    })
    expect(update.updates.dingdingApps).toHaveLength(1)
  })
})
