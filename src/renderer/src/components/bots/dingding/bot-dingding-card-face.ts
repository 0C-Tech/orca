// Pure card-face state logic for a connected DingTalk app row and detail page.
import { translate } from '@/i18n/i18n'
import type { BotDingdingView } from '@/lib/bot-dingding-state'
import type { BotDingdingApp } from '../../../../../shared/bot-types'
import type { ConnectorDingdingAppStatus } from '../../../../../shared/connector-bot-dingding-contract'
import type { BotConnectorStatus } from '../bot-connector-row-parts'
import {
  connectorReconnectingStatus,
  localConnectorStartupError,
  localConnectorStartupStatus
} from '../bot-connector-status'

export type DingdingCardKind =
  | 'connected'
  | 'connecting'
  | 'reconnecting'
  | 'auth-error'
  | 'failed-retrying'
  | 'disconnected'
  | 'pairing-needed'
  | 'credentials-unreadable'
  | 'host-start-failed'
  | 'loading'

export type DingdingCardFace = {
  kind: DingdingCardKind
  description: string
  status: BotConnectorStatus | null
  live: ConnectorDingdingAppStatus | null
}

export function dingdingCardFace(app: BotDingdingApp, view: BotDingdingView): DingdingCardFace {
  const fallbackDesc = app.botName || app.appName || app.appKey
  const installedBy = app.ownerName
    ? translate('bots.dingding.connection.installedBy', 'installed by {{name}}', {
        name: app.ownerName
      })
    : fallbackDesc

  if (view.status === 'loading') {
    return {
      kind: 'loading',
      description: installedBy,
      status: {
        label: translate('settings.bots.discordStatus.checking', 'Checking'),
        tone: 'neutral'
      },
      live: null
    }
  }
  const startupError = localConnectorStartupError(view)
  if (startupError) {
    return {
      ...localConnectorStartupStatus(startupError),
      description: installedBy,
      live: null
    }
  }
  if (view.status !== 'ready') {
    return {
      kind: 'disconnected',
      description: installedBy,
      status: {
        label: translate('bots.dingding.connection.disconnected', 'Disconnected'),
        tone: 'attention'
      },
      live: null
    }
  }
  const live = view.dingding.apps.find((entry) => entry.appKey === app.appKey) ?? null
  if (!live) {
    return {
      kind: 'disconnected',
      description: installedBy,
      status: {
        label: translate('bots.dingding.connection.disconnected', 'Disconnected'),
        tone: 'attention'
      },
      live: null
    }
  }
  const desc = live.ownerName
    ? translate('bots.dingding.connection.installedBy', 'installed by {{name}}', {
        name: live.ownerName
      })
    : live.botName || live.appName || live.tenantName || app.botName || app.appName || app.appKey
  if (live.wsState === 'failed') {
    if (live.wsFailureReason === 'auth_error') {
      return {
        kind: 'auth-error',
        description: desc,
        status: {
          label: translate('bots.dingding.connection.disconnected', 'Disconnected'),
          tone: 'attention'
        },
        live
      }
    }
    return {
      kind: 'failed-retrying',
      description: desc,
      status: {
        label: translate('bots.dingding.connection.disconnectedRetrying', 'Disconnected, retrying'),
        tone: 'neutral'
      },
      live
    }
  }
  if (live.wsState === 'disconnected') {
    return {
      kind: 'disconnected',
      description: desc,
      status: {
        label: translate('bots.dingding.connection.disconnected', 'Disconnected'),
        tone: 'attention'
      },
      live
    }
  }
  if (live.wsState === 'connecting') {
    return {
      kind: 'connecting',
      description: desc,
      status: {
        label: translate('bots.dingding.connection.connecting', 'Connecting…'),
        tone: 'neutral'
      },
      live
    }
  }
  if (live.wsState === 'reconnecting') {
    return {
      kind: 'reconnecting',
      description: desc,
      status: connectorReconnectingStatus(),
      live
    }
  }
  if (!live.ownerStaffId && !app.ownerStaffId) {
    return {
      kind: 'pairing-needed',
      description: desc,
      status: {
        label: translate('bots.dingding.connection.pairingNeeded', 'Pairing needed'),
        tone: 'attention'
      },
      live
    }
  }
  return { kind: 'connected', description: desc, status: null, live }
}

export const formatDingdingPairingCommand = (code: string): string => `pair ${code}`
