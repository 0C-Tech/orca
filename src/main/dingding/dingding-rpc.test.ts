import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ORCA_CLOUD_DINGDING_CONNECTOR_FLAG } from '../../shared/orca-profiles/orca-cloud-capabilities'
import { createDefaultLocalOrcaProfile } from '../../shared/orca-profiles/orca-profiles'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import type { RpcContext } from '../runtime/rpc/core'
import { BOT_DINGDING_METHODS } from '../runtime/rpc/methods/bots-dingding'
import type { DingdingHostService } from './dingding-host-service'

const identity = {
  userId: 'user_test_dingding_rpc',
  cloudProfileId: 'cloud_test_dingding_rpc',
  email: 'tester@example.test',
  linkedAt: 1
}
const profile = { ...createDefaultLocalOrcaProfile(1), cloud: identity }

async function setFlag(flagValue: boolean | null): Promise<void> {
  const flags: Record<string, boolean> =
    typeof flagValue === 'boolean' ? { [ORCA_CLOUD_DINGDING_CONNECTOR_FLAG]: flagValue } : {}
  const session = {
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: 2,
    identity,
    capabilities: { flags, refreshedAt: 1 }
  }
  observeActiveTeamSession('/orca', profile.id, flagValue === null ? undefined : session)
  await Promise.resolve()
}

const stateMethod = BOT_DINGDING_METHODS.find((entry) => entry.name === 'bots.dingding.state')!
const callState = stateMethod.handler as unknown as (
  params: undefined,
  ctx: RpcContext
) => Promise<unknown>

function stateContext(host: unknown, lifecycle: unknown): RpcContext {
  return {
    runtime: { dingdingHost: host, dingdingHostLifecycle: lifecycle }
  } as unknown as RpcContext
}

describe('bots.dingding.state switch gate', () => {
  beforeEach(() => {
    initializeActiveTeamProfile('/orca', profile)
  })

  afterEach(async () => {
    await setFlag(null)
  })

  it('answers dingding_off while the connector switch is off, and reads apps again when it is back on', async () => {
    const apps = [
      {
        appKey: 'ding-key-1',
        robotCode: 'ding-key-1',
        botId: 'bot-scout',
        wsState: 'disconnected' as const,
        wsHistory: [],
        apiErrors: []
      }
    ]
    const fakeHost = { listAppStates: async () => apps } as unknown as DingdingHostService
    const lifecycle = {
      ensureStarted: async () => ({ status: 'ready' as const, host: fakeHost }),
      ensureStartedCount: 0
    }
    const ctx = stateContext(null, lifecycle)

    await setFlag(false)
    expect(await callState(undefined, ctx)).toEqual({ ok: false, error: 'dingding_off' })

    await setFlag(true)
    expect(await callState(undefined, ctx)).toEqual({ ok: true, value: { apps } })
  })
})

const peopleMethod = BOT_DINGDING_METHODS.find((entry) => entry.name === 'bots.dingding.people')!
const callPeople = peopleMethod.handler as unknown as (
  params: { botId: string; appKey: string; query: string },
  ctx: RpcContext
) => Promise<unknown>

describe('bots.dingding.people', () => {
  const seen = [
    { appKey: 'ding-key-1', staffId: 'staff-1', name: '张三', lastSeenAt: 1 },
    { appKey: 'ding-key-1', staffId: 'staff-2', name: '李四', lastSeenAt: 2 }
  ]
  const host = {
    stateStore: { listSeenPeople: (appKey: string) => (appKey === 'ding-key-1' ? seen : []) }
  } as unknown as DingdingHostService
  const bots = [
    { id: 'bot-scout', dingdingApps: [{ appKey: 'ding-key-1', robotCode: 'ding-key-1' }] }
  ]
  const ctx = {
    runtime: {
      dingdingHost: host,
      dingdingHostLifecycle: null,
      bots: { list: () => bots }
    }
  } as unknown as RpcContext

  it('lists senders this app has heard from, filtered by name or staffId', async () => {
    expect(
      await callPeople({ botId: 'bot-scout', appKey: 'ding-key-1', query: '张' }, ctx)
    ).toEqual({ ok: true, value: { people: [{ staffId: 'staff-1', name: '张三' }] } })
    const all = (await callPeople(
      { botId: 'bot-scout', appKey: 'ding-key-1', query: '' },
      ctx
    )) as { ok: true; value: { people: unknown[] } }
    expect(all.value.people).toHaveLength(2)
  })

  it('refuses an app the bot does not own', async () => {
    expect(await callPeople({ botId: 'bot-scout', appKey: 'ding-other', query: '' }, ctx)).toEqual({
      ok: false,
      error: 'app_not_found'
    })
  })
})

const exportMethod = BOT_DINGDING_METHODS.find(
  (entry) => entry.name === 'bots.dingding.exportDiagnostics'
)!
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: invokes the registered handler directly like the state test above.
const callExport = exportMethod.handler as unknown as (
  params: { botId: string; appKey: string },
  ctx: RpcContext
) => Promise<unknown>

describe('bots.dingding.exportDiagnostics', () => {
  it('answers the redacted diagnostics JSON for the app named by botId + appKey', async () => {
    const app = {
      appKey: 'ding1234567890abcdef',
      robotCode: 'robot-1',
      botId: 'bot-scout',
      wsState: 'connected' as const,
      wsHistory: [{ at: 1, state: 'connected' as const }],
      apiErrors: [
        { at: 2, path: '/v1.0/robot/oToMessages/batchSend', httpStatus: 500, code: '500' }
      ]
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake only needs listAppStates.
    const fakeHost = { listAppStates: async () => [app] } as unknown as DingdingHostService
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler only reads the result shape asserted here.
    const result = (await callExport(
      { botId: 'bot-scout', appKey: 'ding1234567890abcdef' },
      stateContext(fakeHost, null)
    )) as { ok: true; value: { json: string } }
    expect(result.ok).toBe(true)
    type Bundle = {
      connector: string
      appKey: string
      wsState: string
      wsHistory: { at: number; state: string }[]
      apiErrors: { at: number; path: string; httpStatus: number; code: string }[]
    }
    const bundle: Bundle = JSON.parse(result.value.json)
    expect(bundle.connector).toBe('dingding')
    expect(bundle.appKey).toBe('ding****cdef')
    expect(bundle.wsState).toBe('connected')
    expect(bundle.apiErrors).toEqual([
      { at: 2, path: '/v1.0/robot/oToMessages/batchSend', httpStatus: 500, code: '500' }
    ])
  })

  it('answers app_not_found when the app is not part of that bot', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake only needs listAppStates.
    const fakeHost = { listAppStates: async () => [] } as unknown as DingdingHostService
    expect(
      await callExport({ botId: 'bot-scout', appKey: 'missing' }, stateContext(fakeHost, null))
    ).toEqual({ ok: false, error: 'app_not_found' })
  })
})
