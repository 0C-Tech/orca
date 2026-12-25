// Each host's local DingTalk apps, read on demand and shared across connector surfaces.
import {
  BOT_DINGDING_OFF,
  type ConnectorDingdingState
} from '../../../shared/connector-bot-dingding-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../shared/connector-bot-slack-contract'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { connectorHostCall } from './bot-connector-host-calls'
import { createConnectorHostState } from './connector-host-state'

export type BotDingdingView =
  | { status: 'loading' }
  | { status: 'off' }
  | { status: 'ready'; dingding: ConnectorDingdingState }
  | { status: 'failed'; error: string }

async function askDingding(hostId: ExecutionHostId): Promise<BotDingdingView> {
  try {
    const result = await connectorHostCall<ConnectorDingdingState>(hostId, 'bots.dingding.state')
    return result.ok
      ? { status: 'ready', dingding: result.value }
      : result.error === BOT_DINGDING_OFF
        ? { status: 'off' }
        : { status: 'failed', error: result.error }
  } catch {
    return { status: 'failed', error: BOT_SLACK_DESKTOP_ERRORS.failed }
  }
}

function dingdingShape(current: BotDingdingView): string | null {
  if (current.status !== 'ready') {
    return null
  }
  return JSON.stringify(
    current.dingding.apps.map((app) => [
      app.appKey,
      app.robotCode,
      app.botName,
      app.appName,
      app.ownerStaffId,
      app.ownerName,
      app.wsState,
      app.wsFailureReason,
      app.pairingCode,
      app.lastInboundMessageAt
    ])
  )
}

const dingding = createConnectorHostState<BotDingdingView>({
  loading: { status: 'loading' },
  ask: askDingding,
  shape: dingdingShape,
  returnUrl: () => null,
  followBotsSettings: (view) => view.status === 'ready' || view.status === 'failed'
})

export const readBotDingding = dingding.read
export const refreshBotDingding = dingding.refresh
export const subscribeBotDingding = dingding.subscribe
export const awaitDingdingChange = dingding.awaitChange
export const stopAwaitingDingding = dingding.stopAwaiting
export const useDingdingAwait = dingding.useAwait
export const useBotDingding = dingding.useView
