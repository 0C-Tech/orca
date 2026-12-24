import { describe, expect, it } from 'vitest'
import type { BotDingdingApp } from '../../../../../shared/bot-types'
import type { ConnectorDingdingAppStatus } from '../../../../../shared/connector-bot-dingding-contract'
import type { BotDingdingView } from '@/lib/bot-dingding-state'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { botConnectorEntries } from '../../../../../shared/bots/bot-connector-entries'
import { botConnectorEntries as desktopBotConnectorEntries } from '../bot-connector-entries'
import { dingdingCardFace, formatDingdingPairingCommand } from './bot-dingding-card-face'

const APP: BotDingdingApp = {
  appKey: 'ding_key_0001',
  robotCode: 'robot-1',
  appName: 'Northstar',
  botName: 'Scout',
  ownerStaffId: 'staff-owner',
  ownerName: 'Maya Lin'
}

const STATUS: ConnectorDingdingAppStatus = {
  appKey: APP.appKey,
  robotCode: APP.robotCode,
  botId: 'bot-scout',
  ownerStaffId: 'staff-owner',
  ownerName: 'Maya Lin',
  wsState: 'connected',
  wsHistory: [],
  apiErrors: []
}

function view(live: Partial<ConnectorDingdingAppStatus> = {}): BotDingdingView {
  return { status: 'ready', dingding: { apps: [{ ...STATUS, ...live }] } }
}

describe('dingdingCardFace', () => {
  it('reports connected only for a live app whose owner is paired', () => {
    expect(dingdingCardFace(APP, view())).toMatchObject({
      kind: 'connected',
      status: null,
      description: 'installed by Maya Lin'
    })
    expect(
      dingdingCardFace(
        { ...APP, ownerStaffId: undefined },
        view({ ownerStaffId: undefined, wsState: 'connected' })
      )
    ).toMatchObject({ kind: 'pairing-needed', status: { tone: 'attention' } })
    expect(
      dingdingCardFace(APP, view({ wsState: 'connected', ownerStaffId: undefined }))
    ).toMatchObject({ kind: 'connected' })
  })

  it('maps each Stream state to its own face: connecting, reconnecting, auth error, retrying, disconnected', () => {
    expect(dingdingCardFace(APP, view({ wsState: 'connecting' }))).toMatchObject({
      kind: 'connecting',
      status: { tone: 'neutral' }
    })
    expect(dingdingCardFace(APP, view({ wsState: 'reconnecting' }))).toMatchObject({
      kind: 'reconnecting',
      status: { tone: 'neutral' }
    })
    expect(
      dingdingCardFace(APP, view({ wsState: 'failed', wsFailureReason: 'auth_error' }))
    ).toMatchObject({ kind: 'auth-error', status: { tone: 'attention' } })
    expect(
      dingdingCardFace(APP, view({ wsState: 'failed', wsFailureReason: 'other' }))
    ).toMatchObject({
      kind: 'failed-retrying',
      status: { tone: 'neutral' }
    })
    expect(dingdingCardFace(APP, view({ wsState: 'disconnected' }))).toMatchObject({
      kind: 'disconnected',
      status: { tone: 'attention' }
    })
  })

  it('follows the connector host: loading, off (disconnected), credentials unreadable and a missing live app', () => {
    expect(dingdingCardFace(APP, { status: 'loading' })).toMatchObject({ kind: 'loading' })
    expect(dingdingCardFace(APP, { status: 'off' })).toMatchObject({ kind: 'disconnected' })
    expect(
      dingdingCardFace(APP, { status: 'failed', error: 'credentials_unreadable' })
    ).toMatchObject({ kind: 'credentials-unreadable' })
    expect(dingdingCardFace(APP, { status: 'ready', dingding: { apps: [] } })).toMatchObject({
      kind: 'disconnected',
      live: null
    })
  })

  it('feeds needsOwner through both connector entry lists and keeps one row per app key', () => {
    const chat = (live: Partial<ConnectorDingdingAppStatus> = {}) => ({
      slack: () => ({ workspace: null, needsOwner: false, updateNeeded: false }),
      linearNeedsOwner: () => false,
      dingdingNeedsOwner: (app: BotDingdingApp) =>
        dingdingCardFace(app, view(live)).status !== null,
      github: { installations: [], needsOwner: false },
      google: null,
      composio: { key: undefined, added: false, unread: false, connections: [] },
      tools: null,
      words: {
        webhooks: 'Webhooks',
        viaComposio: 'via',
        composioApps: 'apps',
        titleSeparator: ' · '
      }
    })
    const bot = makeTestBot({ dingdingApps: [APP] })
    const entries = botConnectorEntries(bot, chat({ wsState: 'reconnecting' }))
    expect(entries.filter((entry) => entry.kind === 'dingding')).toHaveLength(1)
    expect(entries.find((entry) => entry.kind === 'dingding')?.needsOwner).toBe(true)
    const connected = botConnectorEntries(bot, chat({ ownerStaffId: 'staff-owner' }))
    expect(connected.find((entry) => entry.kind === 'dingding')?.needsOwner).toBe(false)
    expect(desktopBotConnectorEntries).toBeTypeOf('function')
  })

  it('formats the pairing command the owner sends by direct message', () => {
    expect(formatDingdingPairingCommand('AB12CD')).toBe('pair AB12CD')
  })
})
