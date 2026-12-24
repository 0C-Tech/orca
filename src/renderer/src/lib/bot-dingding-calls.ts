// A host's DingTalk setup (`bots.dingding.*`), run on that host through the shared connector call.
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type {
  ConnectorDingdingAppStatus,
  ConnectorDingdingPeopleResult,
  ConnectorDingdingState
} from '../../../shared/connector-bot-dingding-contract'
import { connectorHostCall as call } from './bot-connector-host-calls'

export function botDingdingCalls(hostId: ExecutionHostId) {
  return {
    state: () => call<ConnectorDingdingState>(hostId, 'bots.dingding.state'),
    connectManual: (args: {
      botId: string
      appKey: string
      appSecret: string
      robotCode?: string
      appName?: string
      replaceAppKey?: string
    }) => call<ConnectorDingdingAppStatus>(hostId, 'bots.dingding.connectManual', args),
    disconnect: (args: { botId: string; appKey: string }) =>
      call<undefined>(hostId, 'bots.dingding.disconnect', args),
    people: (args: { botId: string; appKey: string; query: string }) =>
      call<ConnectorDingdingPeopleResult>(hostId, 'bots.dingding.people', args)
  }
}
