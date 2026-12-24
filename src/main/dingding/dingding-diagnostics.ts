// Strict-allowlist redacted diagnostics exporter for local DingTalk connections. Nothing outside
// the allowlist leaves the host: no AppSecret, accessToken, sessionWebhook, message text or names.
import type {
  DingdingApiErrorRecord,
  DingdingConnectionState,
  DingdingWsHistoryEntry
} from '../../shared/connector-bot-dingding-contract'
import { maskDingdingAppKey } from '../../shared/connector-bot-dingding-contract'
import { sanitizeDingdingPath } from './dingding-api-errors'

export { maskDingdingAppKey }

const MAX_HISTORY_ENTRIES = 20
const MAX_API_ERRORS = 20

export type DingdingDiagnosticsInput = {
  appKey: string
  wsState: DingdingConnectionState
  wsHistory: readonly DingdingWsHistoryEntry[]
  apiErrors: readonly DingdingApiErrorRecord[]
  orcaVersion?: string
  platform?: NodeJS.Platform
}

export type DingdingDiagnosticsBundle = {
  connector: 'dingding'
  orcaVersion: string
  platform: string
  appKey: string
  wsState: DingdingConnectionState
  wsHistory: { at: number; state: DingdingConnectionState }[]
  apiErrors: { at: number; path: string; httpStatus: number; code: string }[]
}

export function buildDingdingDiagnosticsBundle(
  input: DingdingDiagnosticsInput
): DingdingDiagnosticsBundle {
  return {
    connector: 'dingding',
    orcaVersion:
      input.orcaVersion ??
      process.env.ORCA_APP_VERSION ??
      process.env.npm_package_version ??
      'unknown',
    platform: input.platform ?? process.platform,
    appKey: maskDingdingAppKey(input.appKey),
    wsState: input.wsState,
    wsHistory: input.wsHistory.slice(-MAX_HISTORY_ENTRIES).map((entry) => ({
      at: entry.at,
      state: entry.state
    })),
    apiErrors: input.apiErrors.slice(-MAX_API_ERRORS).map((entry) => ({
      at: entry.at,
      path: sanitizeDingdingPath(entry.path),
      httpStatus: entry.httpStatus,
      code: entry.code
    }))
  }
}
