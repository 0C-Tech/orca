import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeDingdingWire } from './__tests__/fake-dingding-stream'
import { DingdingStreamClient } from './dingding-stream-client'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

describe('DingdingStreamClient', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('subscribes to the robot message topic, ACKs raw frames before the handler, and skips SYSTEM dispatch', async () => {
    let releaseHandler: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      releaseHandler = resolve
    })
    const callbacks: { topic: string; rawData: string }[] = []
    const states: string[] = []
    const wires: FakeDingdingWire[] = []
    const urls: string[] = []
    let requestBody: Record<string, unknown> | null = null

    const fetchFn: typeof fetch = async (_input, init) => {
      requestBody = JSON.parse(String(init?.body))
      return jsonResponse({
        endpoint: 'wss://api.dingtalk.com/connect',
        ticket: 'ticket 1'
      })
    }
    const client = new DingdingStreamClient(
      { appKey: 'ding-key-1', appSecret: 'ding-secret-1' },
      {
        onCallback: async (topic, rawData) => {
          callbacks.push({ topic, rawData })
          await gate
        },
        onState: (state) => {
          states.push(state)
        }
      },
      {
        fetchFn,
        makeSocket: (url) => {
          urls.push(url)
          const wire = new FakeDingdingWire()
          wires.push(wire)
          return wire
        },
        pingIntervalMs: 60_000
      }
    )

    const connecting = client.connect()
    await vi.waitFor(() => expect(wires).toHaveLength(1))
    wires[0]!.open()
    await expect(connecting).resolves.toBe(true)

    expect(urls[0]).toBe('wss://api.dingtalk.com/connect?ticket=ticket%201')
    expect(requestBody).toEqual({
      clientId: 'ding-key-1',
      clientSecret: 'ding-secret-1',
      subscriptions: [
          { topic: '/v1.0/im/bot/messages/get', type: 'kCallback' },
          { topic: '/v1.0/card/instances/callback', type: 'kCallback' }
        ],
      ua: 'orca-dingding/1'
    })
    expect(states).toEqual(['connecting', 'connected'])

    const raw = JSON.stringify({ msgId: 'msg-1', text: { content: 'hi', isReplyMsg: false } })
    wires[0]!.pushFrame({
      type: 'CALLBACK',
      headers: { messageId: 'frame-1', topic: '/v1.0/im/bot/messages/get' },
      data: raw
    })
    // The ACK is written synchronously; the business handler is still blocked on the gate.
    expect(wires[0]!.sent).toHaveLength(1)
    expect(JSON.parse(wires[0]!.sent[0]!)).toMatchObject({
      code: 200,
      headers: { messageId: 'frame-1', contentType: 'application/json' },
      message: 'OK'
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(callbacks).toEqual([{ topic: '/v1.0/im/bot/messages/get', rawData: raw }])
    releaseHandler()

    wires[0]!.pushFrame({
      type: 'SYSTEM',
      headers: { messageId: 'frame-2', topic: 'ping' },
      data: 'ping-data'
    })
    expect(wires[0]!.sent).toHaveLength(2)
    expect(JSON.parse(wires[0]!.sent[1]!)).toMatchObject({
      code: 200,
      headers: { messageId: 'frame-2' },
      data: 'ping-data'
    })
    expect(callbacks).toHaveLength(1)

    wires[0]!.close()
    await vi.waitFor(() => expect(states.at(-1)).toBe('reconnecting'))
    client.close()
  })

  it('reports failed with auth_error when the gateway rejects the credential', async () => {
    const states: string[] = []
    const fetchFn: typeof fetch = async () => jsonResponse({ code: 'InvalidAppKey' }, 401)
    const client = new DingdingStreamClient(
      { appKey: 'ding-key-1', appSecret: 'ding-secret-1' },
      {
        onCallback: () => undefined,
        onState: (state) => {
          states.push(state)
        }
      },
      {
        fetchFn,
        makeSocket: () => new FakeDingdingWire()
      }
    )
    expect(await client.connect()).toBe(false)
    expect(client.failureReason).toBe('auth_error')
    expect(states).toEqual(['connecting', 'failed'])
  })

  it('pings the gateway and drops the socket after a pong timeout', async () => {
    vi.useFakeTimers()
    const states: string[] = []
    const wires: FakeDingdingWire[] = []
    const fetchFn: typeof fetch = async () =>
      jsonResponse({
        endpoint: 'wss://api.dingtalk.com/connect',
        ticket: 't1'
      })
    const client = new DingdingStreamClient(
      { appKey: 'ding-key-1', appSecret: 'ding-secret-1' },
      {
        onCallback: () => undefined,
        onState: (state) => {
          states.push(state)
        }
      },
      {
        fetchFn,
        makeSocket: () => {
          const wire = new FakeDingdingWire()
          wires.push(wire)
          return wire
        },
        pingIntervalMs: 30_000,
        pingTimeoutMs: 10_000
      }
    )
    const connecting = client.connect()
    await vi.advanceTimersByTimeAsync(0)
    wires[0]!.open()
    await expect(connecting).resolves.toBe(true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(wires[0]!.pingCount).toBe(1)
    expect(states.at(-1)).toBe('connected')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(states.at(-1)).toBe('reconnecting')
    client.close()
  })
})
