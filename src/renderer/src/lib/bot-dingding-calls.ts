// A host's DingTalk setup (`bots.dingding.*`), run on that host through the shared connector call.
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { connectorHostCall as call } from './bot-connector-host-calls'

export function botDingdingCalls(hostId: ExecutionHostId) {
  return {
    state: () => call(hostId, 'bots.dingding.state'),
    connectManual: (args: {
      botId: string
      appKey: string
      appSecret: string
      robotCode?: string
      appName?: string
      replaceAppKey?: string
    }) => call(hostId, 'bots.dingding.connectManual', args),
    disconnect: (args: { botId: string; appKey: string }) =>
      call(hostId, 'bots.dingding.disconnect', args),
    people: (args: { botId: string; appKey: string; query: string }) =>
      call(hostId, 'bots.dingding.people', args)
  }
}
