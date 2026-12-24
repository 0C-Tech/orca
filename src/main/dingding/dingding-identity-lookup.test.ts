import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { DingdingCredential, DingdingCredentialPatch } from './dingding-credential-store'
import { completeDingdingOwnerPairing, dingdingOwnerStaffId } from './dingding-identity-lookup'

const APP_KEY = 'ding-key-1'

function credential(): DingdingCredential {
  return {
    appKey: APP_KEY,
    appSecret: 'ding-secret-1',
    robotCode: 'robot-1',
    botId: 'bot-scout',
    installationId: 'installation-1',
    updatedAt: '2026-12-24T00:00:00.000Z'
  }
}

describe('completeDingdingOwnerPairing', () => {
  it('records the first owner on the credential with a CAS guard and mirrors it to the bot record once', async () => {
    const current = credential()
    const updateAppMetadata = vi.fn(
      async (
        appKey: string,
        patch: DingdingCredentialPatch,
        expected?: (e: DingdingCredential) => boolean
      ) => {
        if (appKey !== current.appKey || (expected && !expected(current))) {
          return null
        }
        Object.assign(current, patch)
        return current
      }
    )
    const onOwnerPaired = vi.fn()
    expect(
      await completeDingdingOwnerPairing(
        { updateAppMetadata },
        credential(),
        'staff-owner',
        'Owner Nick',
        onOwnerPaired
      )
    ).toBe(true)
    expect(current.ownerStaffId).toBe('staff-owner')
    expect(current.ownerName).toBe('Owner Nick')
    expect(onOwnerPaired).toHaveBeenCalledWith('bot-scout', APP_KEY, 'staff-owner', 'Owner Nick')

    expect(
      await completeDingdingOwnerPairing(
        { updateAppMetadata },
        credential(),
        'staff-second',
        'Second',
        onOwnerPaired
      )
    ).toBe(false)
    expect(current.ownerStaffId).toBe('staff-owner')
    expect(onOwnerPaired).toHaveBeenCalledTimes(1)
  })

  it('reads the owner from the credential first, then from the bot record', () => {
    const bot = makeTestBot({
      dingdingApps: [{ appKey: APP_KEY, robotCode: 'robot-1', ownerStaffId: 'staff-record' }]
    }) as Bot
    expect(dingdingOwnerStaffId(bot, APP_KEY, null)).toBe('staff-record')
    expect(dingdingOwnerStaffId(bot, APP_KEY, { ownerStaffId: 'staff-credential' })).toBe(
      'staff-credential'
    )
  })
})
