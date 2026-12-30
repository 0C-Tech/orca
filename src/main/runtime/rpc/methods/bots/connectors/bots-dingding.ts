// Host RPC methods for local DingTalk setup, state and disconnect.
import {
  BOT_DINGDING_OFF,
  type ConnectorDingdingAppStatus,
  type ConnectorDingdingDiagnosticsResult,
  type ConnectorDingdingPeopleResult,
  type ConnectorDingdingResult,
  type ConnectorDingdingState
} from '#shared/connector-bot-dingding-contract'
import {
  BotDingdingAppKey,
  BotDingdingConnectManual,
  BotDingdingDisconnect,
  BotDingdingPeople
} from '#shared/rpc-contract/bots-connector-setup-params'
import { createLocalConnectorRpc } from '../../../../../connector-cloud/local-connector-host-rpc'
import { dingdingConnectorOn } from '../../../../../dingding/dingding-switch'
import {
  DingdingCredentialStore,
  type DingdingCredentialInput
} from '../../../../../dingding/dingding-credential-store'
import type { DingdingHostService } from '../../../../../dingding/dingding-host-service'
import { buildDingdingDiagnosticsBundle } from '../../../../../dingding/dingding-diagnostics'
import { connectDingdingManual } from '../../../../../dingding/dingding-setup-service'
import { botShareScopeOf } from '../../../../../bots/team-share/bot-share-chats'
import { botShareLocalConnectorAnswer } from '../../../../../bots/team-share/bot-share-connector-views'
import type { RpcContext } from '../../../core'
import { defineMethod } from '../../../core'

const ok = <T>(value: T): ConnectorDingdingResult<T> => ({ ok: true, value })
const fail = <T>(error: string): ConnectorDingdingResult<T> => ({ ok: false, error })

const dingdingRpc = createLocalConnectorRpc<
  RpcContext,
  DingdingHostService,
  DingdingCredentialInput
>({
  offError: BOT_DINGDING_OFF,
  isEnabled: dingdingConnectorOn,
  getHost: (ctx) => ctx.runtime.parts.bots.dingdingHost,
  getLifecycle: (ctx) => ctx.runtime.parts.bots.dingdingHostLifecycle,
  isTeammate: (ctx) => botShareScopeOf(ctx) !== null,
  teammateAnswer: botShareLocalConnectorAnswer,
  overwriteCredentials: (filePath, cred) =>
    new DingdingCredentialStore(filePath).overwriteWithApp(cred)
})

export const BOT_DINGDING_METHODS = [
  defineMethod({
    name: 'bots.dingding.state',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: (_params, ctx): Promise<ConnectorDingdingResult<ConnectorDingdingState>> =>
      dingdingRpc.readState(ctx, async (host) => ({ apps: await host.listAppStates() }), {
        apps: []
      })
  }),
  defineMethod({
    name: 'bots.dingding.connectManual',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotDingdingConnectManual,
    handler: (params, ctx): Promise<ConnectorDingdingResult<ConnectorDingdingAppStatus>> =>
      dingdingRpc.withSetupHost(ctx, async (host, recovery) => {
        try {
          return await connectDingdingManual(
            host,
            params,
            {
              getBots: () => ctx.runtime.parts.bots.records.list(),
              updateBot: (id, updater) => ctx.runtime.parts.bots.records.update(id, updater)
            },
            recovery
          )
        } catch (error) {
          return fail(error instanceof Error ? error.message : 'connect_failed')
        }
      })
  }),
  defineMethod({
    name: 'bots.dingding.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotDingdingDisconnect,
    handler: ({ botId, appKey }, ctx): Promise<ConnectorDingdingResult<undefined>> =>
      dingdingRpc.withHost(ctx, async (host) => {
        const cred = await host.credentialStore.getApp(appKey)
        if (cred && cred.botId !== botId) {
          return fail('app_not_found')
        }
        await host.disconnectApp(appKey, { deleteCredentials: true })
        await ctx.runtime.parts.bots.records
          .update(botId, (saved) => ({
            dingdingApps: (saved.dingdingApps ?? []).filter((entry) => entry.appKey !== appKey),
            members: saved.members.filter(
              (member) => !(member.source === 'dingding' && member.workspaceId === appKey)
            )
          }))
          .catch((error: unknown) => {
            if (!(error instanceof Error && error.message === 'bot_not_found')) {
              throw error
            }
          })
        return ok(undefined)
      })
  }),
  defineMethod({
    name: 'bots.dingding.people',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotDingdingPeople,
    handler: (
      { botId, appKey, query },
      ctx
    ): Promise<ConnectorDingdingResult<ConnectorDingdingPeopleResult>> =>
      dingdingRpc.withHost(ctx, async (host) => {
        const bots = ctx.runtime.parts.bots.records.list()
        const bot = bots.find((entry) => entry.id === botId)
        if (!bot) {
          return fail('bot_not_found')
        }
        const owned = (bot.dingdingApps ?? []).some((entry) => entry.appKey === appKey)
        if (!owned) {
          return fail('app_not_found')
        }
        const needle = query.trim().toLowerCase()
        const seen = host.stateStore.listSeenPeople(appKey)
        return ok({
          people: seen
            .map((person) => ({
              staffId: person.staffId,
              name: person.name || person.staffId
            }))
            .filter(
              (person) =>
                !needle ||
                person.name.toLowerCase().includes(needle) ||
                person.staffId.toLowerCase().includes(needle)
            )
        })
      })
  }),
  defineMethod({
    name: 'bots.dingding.exportDiagnostics',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotDingdingAppKey,
    handler: (
      { botId, appKey },
      ctx
    ): Promise<ConnectorDingdingResult<ConnectorDingdingDiagnosticsResult>> =>
      dingdingRpc.withHost(ctx, async (host) => {
        const app = (await host.listAppStates(botId)).find((entry) => entry.appKey === appKey)
        if (!app) {
          return fail('app_not_found')
        }
        return ok({
          json: JSON.stringify(
            buildDingdingDiagnosticsBundle({
              appKey: app.appKey,
              wsState: app.wsState,
              wsHistory: app.wsHistory,
              apiErrors: app.apiErrors
            }),
            null,
            2
          )
        })
      })
  })
]
