import { describe, expect, it } from 'vitest'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { BOT_CONNECTORS, connectorAdded, localConnectorAvailable } from './bot-connectors'

describe('DingTalk connector entry', () => {
  it('lists DingTalk in the connector catalog as an account-link connector', () => {
    const dingding = BOT_CONNECTORS.find((connector) => connector.id === 'dingding')
    expect(dingding).toBeDefined()
    expect(dingding?.available).toBe(true)
    expect(dingding?.add).toBe('link')
    expect(dingding?.label).toBeTruthy()
    expect(BOT_CONNECTORS.findIndex((connector) => connector.id === 'dingding')).toBe(
      BOT_CONNECTORS.findIndex((connector) => connector.id === 'lark') + 1
    )
  })

  it('marks DingTalk added only once a bot record has a dingdingApp', () => {
    expect(connectorAdded(makeTestBot(), 'dingding')).toBe(false)
    expect(
      connectorAdded(
        makeTestBot({ dingdingApps: [{ appKey: 'ding-key-1', robotCode: 'ding-key-1' }] }),
        'dingding'
      )
    ).toBe(true)
  })

  it('treats the connector as unavailable while its host state is off and available when ready', () => {
    expect(localConnectorAvailable({ status: 'off' })).toBe(false)
    expect(localConnectorAvailable({ status: 'ready' })).toBe(true)
  })
})
