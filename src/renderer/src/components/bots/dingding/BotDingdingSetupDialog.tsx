// @protected-copy: drawn inside the security-surface setup dialog
import React, { useId, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { DingtalkIcon } from '@/components/icons/DingtalkIcon'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-catalog'
import { botDingdingCalls } from '@/lib/bot-dingding-calls'
import { refreshBotDingding } from '@/lib/bot-dingding-state'
import type { Bot, BotDingdingApp } from '#shared/bot-types'
import { botErrorMessage } from '../core/bot-presentation'
import { ConnectorSetupHeader } from '../connectors/connector-connect-parts'
import { ConnectorSetupDialog, useSetupStepAside } from '../connectors/connector-setup-surface'

const DINGDING = { id: 'dingding', Icon: DingtalkIcon } as const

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
    >
      <ConnectorSetupHeader
        connector={DINGDING}
        title={t('bots.dingding.setup.title', 'Connect {{name}} to DingTalk', { name: bot.name })}
        intro={t(
          'bots.dingding.setup.intro',
          'Create an internal app with a robot in the DingTalk developer console, enable Stream mode, then paste its AppKey and AppSecret.'
        )}
      />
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
