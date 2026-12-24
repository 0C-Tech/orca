// Per-app runtime facts the DingTalk host exposes in status (never any secret): the recent API
// errors ring and the last inbound-message timestamp.
import type { DingdingApiErrorRecord } from '../../shared/connector-bot-dingding-contract'
import {
  DingdingApiErrorLog,
  MAX_API_ERRORS,
  type DingdingApiErrorEntry
} from './dingding-api-errors'

export const DINGDING_MAX_API_ERRORS = MAX_API_ERRORS

export type DingdingAppConnection = {
  apiErrors: DingdingApiErrorEntry[]
  lastInboundMessageAt?: number
}

export class DingdingConnectionLog {
  private readonly errorLogs = new Map<string, DingdingApiErrorLog>()
  private readonly lastInbound = new Map<string, number>()

  get appConnections(): ReadonlyMap<string, DingdingAppConnection> {
    const connections = new Map<string, DingdingAppConnection>()
    for (const [appKey, log] of this.errorLogs) {
      connections.set(appKey, {
        apiErrors: log.list(),
        ...(this.lastInbound.has(appKey)
          ? { lastInboundMessageAt: this.lastInbound.get(appKey) }
          : {})
      })
    }
    for (const [appKey, at] of this.lastInbound) {
      if (!connections.has(appKey)) {
        connections.set(appKey, { apiErrors: [], lastInboundMessageAt: at })
      }
    }
    return connections
  }

  recordApiError(appKey: string, error: DingdingApiErrorRecord): void {
    let log = this.errorLogs.get(appKey)
    if (!log) {
      log = new DingdingApiErrorLog(appKey)
      this.errorLogs.set(appKey, log)
    }
    log.push(error)
  }

  noteInbound(appKey: string, at: number): void {
    this.lastInbound.set(appKey, at)
  }

  delete(appKey: string): void {
    this.errorLogs.delete(appKey)
    this.lastInbound.delete(appKey)
  }

  clear(): void {
    this.errorLogs.clear()
    this.lastInbound.clear()
  }
}
