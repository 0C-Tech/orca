import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'
import { DingdingCredentialStore } from './dingding-credential-store'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function xorBuffer(data: Buffer): Buffer {
  const out = Buffer.alloc(data.length)
  for (let i = 0; i < data.length; i += 1) {
    out[i] = data[i]! ^ 0x5a
  }
  return out
}

const SECRET = 'ding_app_secret_value_1'

describe('DingdingCredentialStore', () => {
  const dirs: string[] = []
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (plaintext) =>
        Buffer.concat([Buffer.from('ENC:'), xorBuffer(Buffer.from(plaintext, 'utf-8'))]),
      decryptString: (ciphertext) => {
        if (!ciphertext.subarray(0, 4).equals(Buffer.from('ENC:'))) {
          throw new Error('bad ciphertext')
        }
        return xorBuffer(ciphertext.subarray(4)).toString('utf-8')
      }
    })
  })

  afterEach(() => {
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeStore(): { store: DingdingCredentialStore; filePath: string } {
    const dir = mkdtempSync(join(tmpdir(), 'dingding-cred-store-'))
    dirs.push(dir)
    const filePath = join(dir, 'dingding', 'apps.enc')
    return { store: new DingdingCredentialStore(filePath), filePath }
  }

  it('encrypts credentials on disk and round-trips per-app reads and updates', async () => {
    const { store, filePath } = makeStore()

    await store.saveApp({
      appKey: 'ding-key-1',
      appSecret: SECRET,
      robotCode: 'robot-1',
      botId: 'bot-scout',
      appName: '品控机器人',
      botName: 'Scout'
    })

    const rawOnDisk = readFileSync(filePath)
    expect(rawOnDisk.toString('utf-8')).not.toContain(SECRET)
    expect(rawOnDisk.subarray(0, 4).toString('utf-8')).toBe('ENC:')

    const loaded = await store.getApp('ding-key-1')
    expect(loaded).toMatchObject({
      appKey: 'ding-key-1',
      appSecret: SECRET,
      robotCode: 'robot-1',
      botId: 'bot-scout',
      appName: '品控机器人'
    })

    const updated = await store.updateApp('ding-key-1', {
      ownerStaffId: 'staff1',
      ownerName: 'Ada'
    })
    expect(updated?.ownerStaffId).toBe('staff1')
    expect((await store.getApp('ding-key-1'))?.appSecret).toBe(SECRET)
  })

  it('stores several dingdingApps for one bot and deletes them individually or per bot', async () => {
    const { store } = makeStore()
    await store.saveApp({
      appKey: 'ding-key-1',
      appSecret: SECRET,
      robotCode: 'ding-key-1',
      botId: 'bot-scout'
    })
    await store.saveApp({
      appKey: 'ding-key-2',
      appSecret: 'another_secret',
      robotCode: 'robot-2',
      botId: 'bot-scout'
    })
    await store.saveApp({
      appKey: 'ding-key-3',
      appSecret: 'third_secret',
      robotCode: 'robot-3',
      botId: 'bot-other'
    })

    expect((await store.getAppsForBot('bot-scout')).map((app) => app.appKey).sort()).toEqual([
      'ding-key-1',
      'ding-key-2'
    ])
    expect((await store.listApps()).map((app) => app.appKey).sort()).toEqual([
      'ding-key-1',
      'ding-key-2',
      'ding-key-3'
    ])

    expect(await store.deleteApp('ding-key-2')).toBe(true)
    expect(await store.getApp('ding-key-2')).toBeNull()
    expect(await store.deleteAppsForBot('bot-scout')).toEqual(['ding-key-1'])
    expect((await store.listApps()).map((app) => app.appKey)).toEqual(['ding-key-3'])
  })

  it('defaults robotCode to appKey and overwrites an unreadable store with one sealed app', async () => {
    const { store, filePath } = makeStore()
    const saved = await store.saveApp({
      appKey: 'ding-key-1',
      appSecret: SECRET,
      robotCode: '',
      botId: 'bot-scout'
    })
    expect(saved.robotCode).toBe('ding-key-1')

    await store.overwriteWithApp({
      appKey: 'ding-key-2',
      appSecret: 'new_secret',
      robotCode: 'robot-2',
      botId: 'bot-scout'
    })
    expect((await store.listApps()).map((app) => app.appKey)).toEqual(['ding-key-2'])
    expect(readFileSync(filePath).toString('utf-8')).not.toContain('new_secret')
  })

  it('raises a decryption error rather than treating a corrupt store as empty', async () => {
    const { store, filePath } = makeStore()
    const dir = join(filePath, '..')
    rmSync(dir, { recursive: true, force: true })
    const { mkdirSync, writeFileSync } = await import('node:fs')
    mkdirSync(dir, { recursive: true })
    writeFileSync(filePath, 'not a credential file')
    await expect(store.listApps()).rejects.toBeInstanceOf(CredentialDecryptionError)
    expect(existsSync(filePath)).toBe(true)
  })
})
