// @protected-copy: drawn inside the security-surface setup dialog
import React, { useId, useState } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { DingtalkIcon } from '@/components/icons/DingtalkIcon'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-catalog'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { botDingdingCalls } from '@/lib/bot-dingding-calls'
import { refreshBotDingding } from '@/lib/bot-dingding-state'
import type { Bot, BotDingdingApp } from '../../../../../shared/bot-types'
import { botErrorMessage } from '../bot-presentation'
import { ConnectorSetupHeader } from '../connector-connect-parts'
import { ConnectorSetupDialog, useSetupStepAside } from '../connector-setup-surface'

const DINGDING = { id: 'dingding', Icon: DingtalkIcon } as const

const DINGDING_DEV_CONSOLE_URL = 'https://open-dev.dingtalk.com/'
const DWS_REPO_URL = 'https://gitee.com/DingTalk-Real-AI/dingtalk-workspace-cli'
const DWS_INSTALL_UNIX =
  'curl -fsSL https://gitee.com/DingTalk-Real-AI/dingtalk-workspace-cli/raw/main/scripts/install.sh | DWS_GITEE_REPO=DingTalk-Real-AI/dingtalk-workspace-cli sh'
const DWS_INSTALL_WINDOWS =
  "$env:DWS_GITEE_REPO='DingTalk-Real-AI/dingtalk-workspace-cli'; irm https://gitee.com/DingTalk-Real-AI/dingtalk-workspace-cli/raw/main/scripts/install.ps1 | iex"
const DWS_LOGIN = 'dws auth login --device'
const DWS_CREATE_ROBOT =
  'dws dev app robot submit --name 我的机器人 --robot-name 我的机器人 --desc "钉钉机器人" --yes --format json'
const DWS_ROBOT_RESULT = 'dws dev app robot result --task-id <taskId> --format json'
const DWS_CREDENTIALS = 'dws dev app credentials get --unified-app-id <unifiedAppId> --format json'

/** The install one-liner for this computer's shell. */
function dingtalkCliInstallCommand(): string {
  const platform = window.api?.platform?.get?.()?.platform
  return platform === 'win32' ? DWS_INSTALL_WINDOWS : DWS_INSTALL_UNIX
}

function CopyCommandRow(p: { text: string; label: string }): React.JSX.Element {
  return (
    <div className="flex items-center gap-2 rounded-md bg-muted py-1 pr-1 pl-2.5">
      <code className="min-w-0 flex-1 font-mono text-2xs wrap-anywhere text-foreground">
        {p.text}
      </code>
      <CopyTextButton text={p.text} label={p.label} />
    </div>
  )
}

export function BotDingdingSetupDialog(p: {
  bot: Bot
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Update an existing app's credentials in place: same AppKey, new secret. */
  replaceApp?: Pick<BotDingdingApp, 'appKey' | 'robotCode'>
}): React.JSX.Element {
  const { bot, open, onOpenChange, replaceApp } = p
  const t = useTranslate()
  const aside = useSetupStepAside()
  const appKeyId = useId()
  const appSecretId = useId()
  const robotCodeId = useId()
  const service = t('bots.dingding.serviceName', '钉钉')
  const [installCommand] = useState(dingtalkCliInstallCommand)
  const [appKey, setAppKey] = useState(replaceApp?.appKey ?? '')
  const [appSecret, setAppSecret] = useState('')
  const [robotCode, setRobotCode] = useState(replaceApp?.robotCode ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const trimmedKey = appKey.trim()
  const trimmedSecret = appSecret.trim()
  const trimmedRobot = robotCode.trim()
  const ready = trimmedKey !== '' && trimmedSecret !== '' && !busy

  const close = (next: boolean): void => {
    if (busy) {
      return
    }
    if (!next) {
      setError(null)
      if (!replaceApp) {
        setAppKey('')
        setRobotCode('')
      }
      setAppSecret('')
    }
    onOpenChange(next)
  }

  const submit = async (): Promise<void> => {
    if (!ready) {
      return
    }
    setBusy(true)
    setError(null)
    const res = await botDingdingCalls(bot.hostId)
      .connectManual({
        botId: bot.id,
        appKey: trimmedKey,
        appSecret: trimmedSecret,
        ...(trimmedRobot ? { robotCode: trimmedRobot } : {}),
        ...(replaceApp ? { replaceAppKey: replaceApp.appKey } : {})
      })
      .catch((err: unknown) => {
        setError(botErrorMessage(err))
        return null
      })
    setBusy(false)
    if (!res) {
      return
    }
    if (!res.ok) {
      setError(res.error)
      return
    }
    setAppSecret('')
    void refreshBotHost(bot.hostId)
    void refreshBotDingding(bot.hostId)
    onOpenChange(false)
  }

  return (
    <ConnectorSetupDialog
      open={open}
      onOpenChange={close}
      aside={aside}
      connector={DINGDING}
      service={service}
      botName={bot.name}
      waiting={busy}
      scrollable
      contentClassName="sm:max-w-xl"
    >
      <ConnectorSetupHeader
        connector={DINGDING}
        title={t('bots.dingding.setup.title', 'Connect {{name}} to DingTalk', { name: bot.name })}
        intro={t(
          'bots.dingding.setup.intro',
          'Create an internal app with a robot — the DingTalk CLI (dws) does it in a few commands — then paste its AppKey and AppSecret.'
        )}
      />
      {!replaceApp ? (
        <section className="space-y-2 rounded-lg border border-border bg-muted/40 p-3">
          <p className="text-xs font-medium text-foreground">
            {t('bots.dingding.setup.cliTitle', 'Create the app with the DingTalk CLI (dws)')}
          </p>
          <ol className="list-decimal space-y-2 pl-4 text-xs leading-relaxed text-muted-foreground">
            <li className="space-y-1">
              <p>{t('bots.dingding.setup.cliInstall', 'Install the DingTalk CLI:')}</p>
              <CopyCommandRow
                text={installCommand}
                label={t('bots.dingding.setup.copyInstall', 'Copy the install command')}
              />
            </li>
            <li className="space-y-1">
              <p>
                {t(
                  'bots.dingding.setup.cliLogin',
                  'Sign in to DingTalk and pick your organization:'
                )}
              </p>
              <CopyCommandRow
                text={DWS_LOGIN}
                label={t('bots.dingding.setup.copyLogin', 'Copy the login command')}
              />
            </li>
            <li className="space-y-1">
              <p>
                {t(
                  'bots.dingding.setup.cliCreate',
                  'Create the robot app. Change the names and description as you like; the app name allows only Chinese, English letters and digits.'
                )}
              </p>
              <CopyCommandRow
                text={DWS_CREATE_ROBOT}
                label={t('bots.dingding.setup.copyCreate', 'Copy the create-robot command')}
              />
              <p>{t('bots.dingding.setup.cliCreateNote', 'The reply contains a taskId.')}</p>
            </li>
            <li className="space-y-1">
              <p>
                {t(
                  'bots.dingding.setup.cliResult',
                  'Put the taskId in this command and run it until status is SUCCESS. The reply includes unifiedAppId.'
                )}
              </p>
              <CopyCommandRow
                text={DWS_ROBOT_RESULT}
                label={t('bots.dingding.setup.copyResult', 'Copy the task-result command')}
              />
            </li>
            <li className="space-y-1">
              <p>
                {t(
                  'bots.dingding.setup.cliCredentials',
                  'Fetch the credentials: clientId is the AppKey and clientSecret is the AppSecret. Paste both below.'
                )}
              </p>
              <CopyCommandRow
                text={DWS_CREDENTIALS}
                label={t('bots.dingding.setup.copyCredentials', 'Copy the credentials command')}
              />
            </li>
          </ol>
          <p className="text-2xs leading-relaxed text-muted-foreground">
            <Button
              type="button"
              variant="link-quiet"
              size="inlineText"
              onClick={() => openAppHttpLink(DINGDING_DEV_CONSOLE_URL)}
            >
              {t(
                'bots.dingding.setup.devConsole',
                'Already have an app? Open the developer console'
              )}
              <ExternalLink className="size-3" />
            </Button>{' '}
            {t('bots.dingding.setup.devConsoleTail', 'and copy its AppKey and AppSecret.')}{' '}
            <Button
              type="button"
              variant="link-muted"
              size="inlineText"
              onClick={() => openAppHttpLink(DWS_REPO_URL)}
            >
              {t('bots.dingding.setup.cliDocs', 'CLI install guide')}
            </Button>
          </p>
        </section>
      ) : null}
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor={appKeyId}>{t('bots.dingding.setup.appKey', 'AppKey')}</Label>
          <Input
            id={appKeyId}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            disabled={busy || replaceApp !== undefined}
            placeholder={t('bots.dingding.setup.placeholderAppKey', 'clientId')}
            value={appKey}
            onChange={(event) => {
              setAppKey(event.target.value)
              if (error) {
                setError(null)
              }
            }}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={appSecretId}>{t('bots.dingding.setup.appSecret', 'AppSecret')}</Label>
          <Input
            id={appSecretId}
            type="password"
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            placeholder={t('bots.dingding.setup.placeholderAppSecret', 'clientSecret')}
            value={appSecret}
            onChange={(event) => {
              setAppSecret(event.target.value)
              if (error) {
                setError(null)
              }
            }}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={robotCodeId}>
            {t('bots.dingding.setup.robotCode', 'Robot code (optional)')}
          </Label>
          <Input
            id={robotCodeId}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            placeholder={t('bots.dingding.setup.placeholderRobotCode', 'Defaults to the AppKey')}
            value={robotCode}
            onChange={(event) => {
              setRobotCode(event.target.value)
              if (error) {
                setError(null)
              }
            }}
          />
        </div>
        {error ? (
          <p role="status" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => close(false)}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button type="submit" disabled={!ready}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            {busy
              ? t('bots.dingding.setup.connecting', 'Connecting…')
              : replaceApp
                ? t('bots.dingding.setup.update', 'Update connection')
                : t('bots.dingding.setup.connect', 'Connect')}
          </Button>
        </DialogFooter>
      </form>
    </ConnectorSetupDialog>
  )
}
