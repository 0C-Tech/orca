import React, { Suspense, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { DingtalkIcon } from '@/components/icons/DingtalkIcon'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-catalog'
import { botDingdingCalls } from '@/lib/bot-dingding-calls'
import {
  awaitDingdingChange,
  refreshBotDingding,
  stopAwaitingDingding,
  useBotDingding
} from '@/lib/bot-dingding-state'
import { dingdingMembersOf, type Bot, type BotDingdingApp } from '../../../../../shared/bot-types'
import { CONNECTOR_CLIENT_LIMITS } from '../../../../../shared/connectors/connector-cloud-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { AttentionDot } from '../AttentionDot'
import { BotConnectorRow } from '../BotConnectorRow'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../BotHowToAsk'
import { BotConnectorSection } from '../bot-connector-people'
import type { BotConnectorTitle } from '../bot-connector-titles'
import { BotWhoCanAskInsetList } from '../BotWhoCanAskInsetList'
import type { BotWhoCanAskService } from '../BotWhoCanAskList'
import { useBotComputerLabel } from '../use-bot-host-label'
import { botErrorMessage } from '../bot-presentation'
import { dingdingCardFace, formatDingdingPairingCommand } from './bot-dingding-card-face'

const BotDingdingSetupDialog = lazyWithRetry(() =>
  import('./BotDingdingSetupDialog').then((module) => ({
    default: module.BotDingdingSetupDialog
  }))
)

const DINGDING = { id: 'dingding', Icon: DingtalkIcon } as const

function CopyFieldRow(p: { text: string; label: string }): React.JSX.Element {
  return (
    <div className="flex items-center gap-2">
      <span
        title={p.text}
        className="flex h-8 min-w-0 flex-1 items-center truncate rounded-md border border-border bg-muted/60 px-2.5 font-mono text-[11.5px] text-muted-foreground"
      >
        {p.text}
      </span>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-card">
        <CopyTextButton text={p.text} label={p.label} />
      </span>
    </div>
  )
}

function DingdingCallout(p: {
  title: string
  detail: React.ReactNode
  action?: React.ReactNode
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="mb-3 space-y-1.5 rounded-lg border border-border bg-card p-3">
      <div className="flex items-center gap-2">
        <AttentionDot />
        <p className="min-w-0 flex-1 text-xs font-medium text-foreground">{p.title}</p>
        {p.action}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">{p.detail}</p>
      {p.children}
    </div>
  )
}

export function BotDingdingCard(p: {
  bot: Bot
  app: BotDingdingApp
  title?: BotConnectorTitle
  defaultOpen?: boolean
}): React.JSX.Element {
  const { bot, app, title, defaultOpen } = p
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const view = useBotDingding(bot.hostId)
  const face = dingdingCardFace(app, view)
  const [updatingCredentials, setUpdatingCredentials] = useState(false)
  const isLocal = bot.hostId === LOCAL_EXECUTION_HOST_ID
  const hostLabel = useBotComputerLabel(bot.hostId) ?? t('bots.host.thisComputer', 'this computer')
  const service = t('bots.dingding.serviceName', '钉钉')
  const place = face.live?.appName || app.appName || service

  const people = useMemo((): BotWhoCanAskService => {
    const ownerId = face.live?.ownerStaffId ?? app.ownerStaffId ?? null
    const liveOwnerName = face.live?.ownerName ?? app.ownerName ?? null
    return {
      listed: (members) => dingdingMembersOf(members, app.appKey),
      stamp: { source: 'dingding', workspaceId: app.appKey },
      max: CONNECTOR_CLIENT_LIMITS.maxBotWorkspaceMembers,
      search: async (query) => {
        const res = await botDingdingCalls(bot.hostId).people({
          botId: bot.id,
          appKey: app.appKey,
          query
        })
        if (!res.ok) {
          return res
        }
        return {
          ok: true,
          value: {
            members: res.value.people.map((person) => ({
              id: person.staffId,
              name: person.name || person.staffId
            })),
            complete: true
          }
        }
      },
      errorMessage: () =>
        t(
          'bots.dingding.whoCanAsk.loadFailed',
          'Could not load people from {{service}}. Try again.',
          {
            service
          }
        ),
      searchPlaceholder: t('bots.dingding.whoCanAsk.searchIn', 'Search people in {{org}}', {
        org: place
      }),
      peopleHeading: t('bots.dingding.whoCanAsk.peopleIn', 'People in {{org}}', { org: place }),
      addLabel: t('bots.whoCanAsk.addPeople', 'Add people'),
      noMatch: (query) => ({
        title: t('bots.dingding.whoCanAsk.noMatch', 'No person matching “{{query}}”', { query }),
        detail: t(
          'bots.dingding.whoCanAsk.noMatchDetail',
          'People {{name}} has seen in {{org}} appear here.',
          { name: bot.name, org: place }
        )
      }),
      ownerId,
      ownerName: liveOwnerName,
      kind: 'dingding',
      connector: service,
      workspace: place,
      outsiders: t(
        'bots.dingding.whoCanAsk.outsiders',
        'Everyone else is told that only the owner or invited people can ask.'
      ),
      notYet: t('bots.dingding.whoCanAsk.notYet', 'Reconnect {{service}} to add people.', {
        service
      }),
      accessRequests: null
    }
  }, [
    app.appKey,
    app.ownerName,
    app.ownerStaffId,
    bot.hostId,
    bot.id,
    bot.name,
    face.live,
    place,
    service,
    t
  ])

  const disconnect = async (): Promise<void> => {
    const ok = await confirm({
      title: t('bots.dingding.connection.disconnectTitle', 'Disconnect {{name}}?', {
        name: place
      }),
      description: t(
        'bots.dingding.connection.disconnectNote',
        'This closes the DingTalk Stream, removes the saved credentials from {{host}}, and clears its links and Who-can-ask members.',
        { host: hostLabel }
      ),
      confirmLabel: t('bots.dingding.connection.disconnect', 'Disconnect'),
      confirmVariant: 'destructive'
    })
    if (!ok) {
      return
    }
    try {
      const res = await botDingdingCalls(bot.hostId).disconnect({
        botId: bot.id,
        appKey: app.appKey
      })
      if (res.ok) {
        void refreshBotHost(bot.hostId)
        void refreshBotDingding(bot.hostId)
      } else {
        toast.error(
          t(
            'bots.dingding.connection.disconnectFailed',
            'Could not disconnect {{service}}. Try again.',
            { service }
          )
        )
      }
    } catch (error: unknown) {
      toast.error(botErrorMessage(error))
    }
  }

  const appName = face.live?.botName || app.botName || bot.name
  const howToAsk = t(
    'bots.dingding.connection.howToAsk',
    'Send a direct message to <code>{{name}}</code>, or mention <code>@{{name}}</code> in a group. Each DingTalk conversation keeps its own context.',
    { name: appName, ...HOW_TO_ASK_ESCAPED }
  )
  const pairingCode = face.kind === 'pairing-needed' ? face.live?.pairingCode : undefined
  // Pairing finishes in DingTalk, so the card follows the host read while the prompt is shown.
  useEffect(() => {
    if (!pairingCode) {
      return
    }
    const wait = awaitDingdingChange(bot.hostId)
    return () => stopAwaitingDingding(bot.hostId, wait)
  }, [bot.hostId, pairingCode])
  const updateButton = (
    <Button size="xs" variant="outline" onClick={() => setUpdatingCredentials(true)}>
      {t('bots.dingding.connection.updateCredentials', 'Update credentials')}
    </Button>
  )

  const lead =
    face.kind === 'credentials-unreadable' ? (
      <DingdingCallout
        title={t('bots.connector.credentialsUnreadable', 'Couldn’t read credentials')}
        detail={t(
          'bots.dingding.connection.credentialsUnreadableDetail',
          'Couldn’t read the saved {{service}} credentials on {{host}}. Setting it up again replaces its saved DingTalk apps for all agents here.',
          { service, host: hostLabel }
        )}
        action={updateButton}
      />
    ) : face.kind === 'host-start-failed' ? (
      <DingdingCallout
        title={t('bots.connector.failedToStart', 'Failed to start')}
        detail={t(
          'bots.dingding.connection.hostStartFailedDetail',
          'Couldn’t start {{service}} on {{host}}. Check file permissions or restart 0tan.',
          { service, host: hostLabel }
        )}
      />
    ) : face.kind === 'auth-error' ? (
      <DingdingCallout
        title={t('bots.dingding.connection.disconnected', 'Disconnected')}
        detail={t(
          'bots.dingding.connection.failedDetail',
          '{{service}} rejected the saved credentials. The app may have been deleted or its AppSecret changed.',
          { service }
        )}
        action={updateButton}
      />
    ) : pairingCode ? (
      <DingdingCallout
        title={t('bots.dingding.connection.pairingNeeded', 'Pairing needed')}
        detail={t(
          'bots.dingding.connection.pairingPrompt',
          '0tan only takes messages from the app owner. Find the robot you created for this app in {{service}} — it serves {{name}} in 0tan — and send the pairing message below.',
          { name: appName, service }
        )}
        action={
          <Button size="xs" variant="outline" onClick={() => void refreshBotDingding(bot.hostId)}>
            {t('bots.dingding.connection.checkAgain', 'Check again')}
          </Button>
        }
      >
        <ol className="list-decimal space-y-1.5 pl-4 text-xs leading-relaxed text-muted-foreground">
          <li>
            {t(
              'bots.dingding.connection.pairStep1',
              'Open DingTalk and the direct chat with the robot you created for this app (its name is the one you set when creating it).'
            )}
          </li>
          <li>
            {t('bots.dingding.connection.pairStep2', 'Open its direct chat and send this message:')}
            <div className="mt-1.5">
              <CopyFieldRow
                text={formatDingdingPairingCommand(pairingCode)}
                label={t('bots.dingding.connection.copyPairingCode', 'Copy pairing message')}
              />
            </div>
          </li>
          <li>
            {t(
              'bots.dingding.connection.pairStep3',
              '0tan checks by itself and switches this card to Connected once the message arrives.'
            )}
          </li>
        </ol>
        <p className="text-2xs leading-relaxed text-muted-foreground">
          {t(
            'bots.dingding.connection.pairNote',
            'The code is good for 10 minutes; after that this card shows a new one.'
          )}
        </p>
      </DingdingCallout>
    ) : null

  return (
    <BotConnectorRow
      connector={DINGDING}
      name={title ?? service}
      description={face.description}
      status={face.status}
      checking={view.status === 'loading'}
      bot={bot}
      howToAsk={howToAsk}
      people={people}
      defaultOpen={defaultOpen}
      lead={lead}
      remove={{
        label: t('bots.connector.removeFrom', 'Remove from {{place}}…', { place }),
        onSelect: () => void disconnect()
      }}
      body={
        <>
          <BotConnectorSection title={t('bots.connector.howToAsk', 'How to ask')}>
            <div className="mb-3 space-y-1.5 text-xs leading-5 text-muted-foreground">
              <p>
                <BotHowToAsk text={howToAsk} />
              </p>
              <p>
                {isLocal
                  ? t('bots.dingding.connection.listensLocal', 'Listens while {{host}} is awake.', {
                      host: hostLabel
                    })
                  : t(
                      'bots.dingding.connection.listensServer',
                      'Listens while {{host}} is running.',
                      { host: hostLabel }
                    )}
              </p>
            </div>
          </BotConnectorSection>
          <BotWhoCanAskInsetList bot={bot} service={people} />
        </>
      }
    >
      {updatingCredentials ? (
        <Suspense fallback={null}>
          <BotDingdingSetupDialog
            bot={bot}
            replaceApp={{ appKey: app.appKey, robotCode: app.robotCode }}
            open
            onOpenChange={setUpdatingCredentials}
          />
        </Suspense>
      ) : null}
    </BotConnectorRow>
  )
}
