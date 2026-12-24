// Per-app runtime facts the DingTalk host exposes in status (never any secret): the recent API
// errors ring and the last inbound-message timestamp.
import type { DingdingApiErrorRecord } from '../../shared/connector-bot-dingding-contract'

export const DINGDING_MAX_API_ERRORS = 20

export type DingdingAppConnection = {
  apiErrors: DingdingApiErrorRecord[]
  lastInboundMessageAt?: number
}

export class DingdingConnectionLog {
  private readonly connections = new Map<string, DingdingAppConnection>()

  get appConnections(): ReadonlyMap<string, DingdingAppConnection> {
    return this.connections
  }

  recordApiError(appKey: string, error: DingdingApiErrorRecord): void {
    const entry = this.ensure(appKey)
    entry.apiErrors.push(error)
    if (entry.apiErrors.length > DINGDING_MAX_API_ERRORS) {
      entry.apiErrors.splice(0, entry.apiErrors.length - DINGDING_MAX_API_ERRORS)
    }
  }

  noteInbound(appKey: string, at: number): void {
    this.ensure(appKey).lastInboundMessageAt = at
  }

  delete(appKey: string): void {
    this.connections.delete(appKey)
  }

  clear(): void {
    this.connections.clear()
  }

  private ensure(appKey: string): DingdingAppConnection {
    let existing = this.connections.get(appKey)
    if (!existing) {
      existing = { apiErrors: [] }
      this.connections.set(appKey, existing)
    }
    return existing
  }
}
