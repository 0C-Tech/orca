import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DINGDING_SEEN_MESSAGE_TTL_MS, DingdingStateStore } from './dingding-state-store'

describe('DingdingStateStore', () => {
  const dirs: string[] = []
  const stores: DingdingStateStore[] = []

  afterEach(async () => {
    for (const store of stores.splice(0)) {
      store.close()
    }
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('persists msgId dedup across a restart and expires entries after the 7-day TTL', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dingding-state-'))
    dirs.push(dir)
    const file = join(dir, 'dingding-state.json')
    const t0 = 1_700_000_000_000

    const first = new DingdingStateStore(file, { persistDebounceMs: 5 })
    stores.push(first)
    await first.load()
    expect(first.markMessageSeen('app-1', 'msg-1', t0)).toBe(true)
    expect(first.markMessageSeen('app-1', 'msg-1', t0 + 1)).toBe(false)
    expect(first.markMessageSeen('app-2', 'msg-1', t0 + 1)).toBe(true)
    await first.flush({ throwOnError: true })

    const second = new DingdingStateStore(file)
    stores.push(second)
    await second.load()
    expect(second.markMessageSeen('app-1', 'msg-1', t0 + 2)).toBe(false)
    expect(second.markMessageSeen('app-1', 'msg-2', t0 + 2)).toBe(true)
    expect(second.markMessageSeen('app-1', 'msg-1', t0 + DINGDING_SEEN_MESSAGE_TTL_MS + 2)).toBe(
      true
    )
  })

  it('moves an unreadable state file aside instead of overwriting it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dingding-state-'))
    dirs.push(dir)
    const file = join(dir, 'dingding-state.json')
    await writeFile(file, '{not json', 'utf8')

    const store = new DingdingStateStore(file)
    stores.push(store)
    await store.load()
    expect(store.markMessageSeen('app-1', 'msg-1', 1_700_000_000_000)).toBe(true)
    const names = await readdir(dir)
    expect(names).toContain('dingding-state.json.corrupt.bak')
    await store.flush({ throwOnError: true })
    expect(await readdir(dir)).toContain('dingding-state.json')
  })

  it('purges only the target app state', async () => {
    const store = new DingdingStateStore(':memory:')
    stores.push(store)
    expect(store.markMessageSeen('app-1', 'msg-1', 1_700_000_000_000)).toBe(true)
    expect(store.markMessageSeen('app-2', 'msg-2', 1_700_000_000_000)).toBe(true)
    store.purgeApp('app-1')
    expect(store.getLastInboundMessageAt('app-1')).toBeUndefined()
    expect(store.getLastInboundMessageAt('app-2')).toBe(1_700_000_000_000)
  })
})
