// Public DingTalk app status rows: no secret ever leaves this projection.
import type {
  ConnectorDingdingAppStatus,
  DingdingApiErrorRecord,
  DingdingConnectionState,
  DingdingWsFailureReason,
  DingdingWsHistoryEntry
} from '../../shared/connector-bot-dingding-contract'
import type { DingdingCredential } from './dingding-credential-store'

export type DingdingAppStatusSources = {
  connections: ReadonlyMap<
    string,
    { apiErrors: DingdingApiErrorRecord[]; lastInboundMessageAt?: number }
  >
  ws: {
    stateOf: (appKey: string) => DingdingConnectionState
    failureReasonOf: (appKey: string) => DingdingWsFailureReason | undefined
    historyOf: (appKey: string) => DingdingWsHistoryEntry[]
  }
  pairingCodeOf: (appKey: string) => string | undefined
}

export function buildDingdingAppStatuses(
  stored: readonly DingdingCredential[],
  sources: DingdingAppStatusSources
): ConnectorDingdingAppStatus[] {
  return stored.map(
    ({ appSecret: _secret, updatedAt: _updatedAt, installationId: _id, ...meta }) => {
      const connection = sources.connections.get(meta.appKey)
      const wsState = sources.ws.stateOf(meta.appKey)
      const wsFailureReason =
        wsState === 'failed' ? sources.ws.failureReasonOf(meta.appKey) : undefined
      const pairingCode = meta.ownerStaffId ? undefined : sources.pairingCodeOf(meta.appKey)
      return {
        ...meta,
        ...(pairingCode ? { pairingCode } : {}),
        wsState,
        ...(wsFailureReason ? { wsFailureReason } : {}),
        wsHistory: sources.ws.historyOf(meta.appKey),
        apiErrors: connection?.apiErrors ?? [],
        ...(connection?.lastInboundMessageAt !== undefined
          ? { lastInboundMessageAt: connection.lastInboundMessageAt }
          : {})
      }
    }
  )
}
