import type { DingdingStreamWire } from '../dingding-stream-client'

/** In-memory WebSocket used by the DingTalk Stream tests. */
export class FakeDingdingWire implements DingdingStreamWire {
  sent: string[] = []
  closed = false
  terminated = false
  pingCount = 0
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>()

  on(event: string, listener: (...args: unknown[]) => void): this {
    let set = this.listeners.get(event)
    if (!set) {
      set = new Set()
      this.listeners.set(event, set)
    }
    set.add(listener)
    return this
  }

  off(event: string, listener: (...args: unknown[]) => void): this {
    this.listeners.get(event)?.delete(listener)
    return this
  }

  emit(event: string, ...args: unknown[]): void {
    this.listeners.get(event)?.forEach((listener) => listener(...args))
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.emit('close')
  }

  terminate(): void {
    this.terminated = true
    this.closed = true
    this.emit('close')
  }

  ping(): void {
    this.pingCount += 1
  }

  open(): void {
    this.emit('open')
  }

  pushFrame(frame: unknown): void {
    this.emit('message', JSON.stringify(frame))
  }

  pong(): void {
    this.emit('pong')
  }
}
