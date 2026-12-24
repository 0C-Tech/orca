import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeDingdingWire } from './__tests__/fake-dingding-stream'
import type { DingdingStreamClientOptions } from './dingding-stream-client'
import { DingdingStreamManager } from './dingding-stream-manager'

const APP_KEY = 'ding-key-1'

function fakeResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

describe('DingdingStreamManager', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function setup(options?: { enabled?: boolean }) {
    let failGateway = false
    let fetchCount = 0
    const wires: FakeDingdingWire[] = []
    const states: { appKey: string; state: string }[] = []
    const fetchFn: typeof fetch = async () => {
      fetchCount += 1
      if (failGateway) {
        return fakeResponse({}, 500)
      }
      return fakeResponse({ endpoint: 'wss://api.dingtalk.com/connect', ticket: 't1' })
    }
    const clientOptions: DingdingStreamClientOptions = {
      fetchFn,
      makeSocket: () => {
        const wire = new FakeDingdingWire()
        wires.push(wire)
        return wire
      },
      pingIntervalMs: 24 * 60 * 60 * 1_000
    }
    const manager = new DingdingStreamManager({
      isEnabled: () => options?.enabled ?? true,
      clientOptions,
      handlers: {
        onCallback: () => undefined,
        onStateChange: (appKey, state) => states.push({ appKey, state })
      }
    })
    manager.syncApps([{ appKey: APP_KEY, appSecret: 'ding-secret-1' }])
    return {
      manager,
      wires,
      states,
      setFailGateway: (value: boolean) => {
        failGateway = value
      },
      fetchCount: () => fetchCount
    }
  }

  it('backs off 1s, 2s, 4s … capped at 60s and never opens a second connection', async () => {
    vi.useFakeTimers()
    const harness = setup()
    harness.setFailGateway(true)
    harness.manager.start(APP_KEY)
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.fetchCount()).toBe(1)
    expect(harness.manager.stateOf(APP_KEY)).toBe('failed')
    expect(harness.wires).toHaveLength(0)

    for (const delayMs of [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]) {
      const before = harness.fetchCount()
      await vi.advanceTimersByTimeAsync(delayMs - 1)
      expect(harness.fetchCount()).toBe(before)
      await vi.advanceTimersByTimeAsync(1)
      expect(harness.fetchCount()).toBe(before + 1)
    }
    harness.manager.stopAll()
  })

  it('keeps one socket per appKey and reconnects after a drop in 1s', async () => {
    vi.useFakeTimers()
    const harness = setup()
    harness.manager.start(APP_KEY)
    harness.manager.start(APP_KEY)
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.fetchCount()).toBe(1)
    expect(harness.wires).toHaveLength(1)

    harness.wires[0]!.open()
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.manager.stateOf(APP_KEY)).toBe('connected')

    harness.manager.start(APP_KEY)
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.fetchCount()).toBe(1)
    expect(harness.wires).toHaveLength(1)

    harness.wires[0]!.close()
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.manager.stateOf(APP_KEY)).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(999)
    expect(harness.wires).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(harness.wires).toHaveLength(2)
    harness.wires[1]!.open()
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.manager.stateOf(APP_KEY)).toBe('connected')
    expect(harness.manager.historyOf(APP_KEY).length).toBeGreaterThan(0)
    harness.manager.stopAll()
  })

  it('resets the backoff after a successful connection', async () => {
    vi.useFakeTimers()
    const harness = setup()
    harness.setFailGateway(true)
    harness.manager.start(APP_KEY)
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.fetchCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(harness.fetchCount()).toBe(2)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(harness.fetchCount()).toBe(3)

    harness.setFailGateway(false)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(harness.wires).toHaveLength(1)
    harness.wires[0]!.open()
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.manager.stateOf(APP_KEY)).toBe('connected')

    harness.wires[0]!.close()
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.manager.stateOf(APP_KEY)).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(999)
    expect(harness.wires).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(harness.wires).toHaveLength(2)
    harness.manager.stopAll()
  })

  it('stops the socket and pending timer after stop, and never starts while the switch is off', async () => {
    vi.useFakeTimers()
    const harness = setup()
    harness.setFailGateway(true)
    harness.manager.start(APP_KEY)
    await vi.advanceTimersByTimeAsync(0)
    harness.manager.stop(APP_KEY)
    expect(harness.manager.stateOf(APP_KEY)).toBe('disconnected')
    const before = harness.fetchCount()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(harness.fetchCount()).toBe(before)

    const disabled = setup({ enabled: false })
    expect(disabled.manager.start(APP_KEY)).toBe(false)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(disabled.fetchCount()).toBe(0)
    expect(disabled.manager.stateOf(APP_KEY)).toBe('disconnected')
    harness.manager.stopAll()
  })
})
