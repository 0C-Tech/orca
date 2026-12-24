// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot } from '../../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { BotDingdingSetupDialog } from './BotDingdingSetupDialog'

const connectManualMock = vi.fn()
const refreshBotDingdingMock = vi.fn()
const refreshBotHostMock = vi.fn()

vi.mock('@/lib/bot-dingding-calls', () => ({
  botDingdingCalls: () => ({ connectManual: connectManualMock })
}))

vi.mock('@/lib/bot-dingding-state', () => ({
  refreshBotDingding: (...args: unknown[]) => refreshBotDingdingMock(...args)
}))

vi.mock('@/lib/bot-catalog', () => ({
  refreshBotHost: (...args: unknown[]) => refreshBotHostMock(...args)
}))

vi.mock('@/lib/connector-setup-open', () => ({
  useConnectorSetupOpen: () => undefined
}))

const BOT: Bot = {
  id: 'bot-scout',
  name: 'Scout',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folder: 'scout',
  folderWorkspaceId: 'ws-scout',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: false, couldNotFinish: false },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000
}

function renderDialog(onOpenChange = vi.fn()) {
  return render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <BotDingdingSetupDialog bot={BOT} open onOpenChange={onOpenChange} />
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
}

describe('BotDingdingSetupDialog', () => {
  beforeEach(() => {
    connectManualMock.mockReset()
    refreshBotDingdingMock.mockReset()
    refreshBotHostMock.mockReset()
  })

  afterEach(() => {
    cleanup()
  })

  it('submits AppKey, AppSecret and an optional robotCode to bots.dingding.connectManual', async () => {
    connectManualMock.mockResolvedValue({
      ok: true,
      value: { appKey: 'ding_key_0001', robotCode: 'robot-1' }
    })
    const onOpenChange = vi.fn()
    renderDialog(onOpenChange)

    fireEvent.change(screen.getByLabelText('AppKey'), { target: { value: ' ding_key_0001 ' } })
    fireEvent.change(screen.getByLabelText('AppSecret'), { target: { value: 'sec_test_1234' } })
    fireEvent.change(screen.getByLabelText('Robot code (optional)'), {
      target: { value: 'robot-1' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))

    await screen.findByRole('button', { name: 'Connect' })
    expect(connectManualMock).toHaveBeenCalledWith({
      botId: BOT.id,
      appKey: 'ding_key_0001',
      appSecret: 'sec_test_1234',
      robotCode: 'robot-1'
    })
    await vi.waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(refreshBotDingdingMock).toHaveBeenCalled()
    expect(refreshBotHostMock).toHaveBeenCalled()
  })

  it('omits robotCode when left empty and does not submit without both required fields', async () => {
    connectManualMock.mockResolvedValue({ ok: true, value: {} })
    renderDialog()

    const connect = screen.getByRole('button', { name: 'Connect' }) as HTMLButtonElement
    expect(connect.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('AppKey'), { target: { value: 'ding_key_0001' } })
    expect(connect.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('AppSecret'), { target: { value: 'sec_test_1234' } })
    expect(connect.disabled).toBe(false)
    fireEvent.click(connect)

    await vi.waitFor(() => expect(connectManualMock).toHaveBeenCalledTimes(1))
    expect(connectManualMock).toHaveBeenCalledWith({
      botId: BOT.id,
      appKey: 'ding_key_0001',
      appSecret: 'sec_test_1234'
    })
  })

  it('shows DingTalk’s own code and message on failure and keeps the dialog open', async () => {
    connectManualMock.mockResolvedValue({ ok: false, error: 'invalidClientId: appKey not found' })
    const onOpenChange = vi.fn()
    renderDialog(onOpenChange)

    fireEvent.change(screen.getByLabelText('AppKey'), { target: { value: 'ding_bad_key' } })
    fireEvent.change(screen.getByLabelText('AppSecret'), { target: { value: 'sec_bad' } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))

    await screen.findByText('invalidClientId: appKey not found')
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.queryByText('sec_bad')).toBeNull()
  })
})
