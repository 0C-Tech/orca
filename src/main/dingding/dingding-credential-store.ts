// Per-app encrypted credential store for local DingTalk apps. The AppSecret only ever lives here
// (sealed by the host's secret store) and never on the bot record or in logs.
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import * as z from 'zod'
import {
  DingdingAppKeySchema,
  DingdingRobotCodeSchema
} from '../../shared/connector-bot-dingding-contract'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { connectorStateFolder } from '../bots/profile-state-root'
import { writeSealedConnectorCredentials } from '../connector-cloud/local-connector-host-lifecycle'
import { credentialFileExists, inCredentialFileOrder } from '../credentials/credential-file-io'
import {
  CredentialDecryptionError,
  readStoredCredentialToken,
  restrictCredentialFileToOwner,
  writeEncryptedCredential
} from '../credentials/integration-credential-file'

const DingdingAppCredentialSchema = lazyZodSchema(() =>
  z.object({
    appKey: DingdingAppKeySchema,
    appSecret: z.string().min(1),
    robotCode: DingdingRobotCodeSchema,
    botId: z.string().min(1),
    appName: z.string().optional(),
    botName: z.string().optional(),
    tenantName: z.string().optional(),
    ownerStaffId: z.string().min(1).optional(),
    ownerName: z.string().optional(),
    installationId: z.string().min(1).optional(),
    updatedAt: z.string().min(1)
  })
)

const DingdingAppsFileSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    apps: z.record(z.string().min(1), DingdingAppCredentialSchema)
  })
)

export type DingdingCredential = {
  appKey: string
  appSecret: string
  robotCode: string
  botId: string
  appName?: string
  botName?: string
  tenantName?: string
  ownerStaffId?: string
  ownerName?: string
  installationId?: string
  updatedAt: string
}

export type DingdingCredentialInput = Omit<DingdingCredential, 'updatedAt' | 'installationId'> & {
  installationId?: string
  updatedAt?: string
}

export type DingdingCredentialPatch = Partial<Omit<DingdingCredential, 'appKey' | 'installationId'>>

export function defaultDingdingCredentialStorePath(userDataPath?: string): string {
  return join(connectorStateFolder('dingding', userDataPath), 'apps.enc')
}

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

export class DingdingCredentialStore {
  private readonly filePath: string

  constructor(filePath: string = defaultDingdingCredentialStorePath()) {
    this.filePath = filePath
  }

  get path(): string {
    return this.filePath
  }

  listApps(): Promise<DingdingCredential[]> {
    return this.serialized(async () => Object.values(await this.readMap()))
  }

  getApp(appKey: string): Promise<DingdingCredential | null> {
    return this.serialized(async () => (await this.readMap())[appKey] ?? null)
  }

  getAppsForBot(botId: string): Promise<DingdingCredential[]> {
    return this.serialized(async () =>
      Object.values(await this.readMap()).filter((entry) => entry.botId === botId)
    )
  }

  saveApp(input: DingdingCredentialInput): Promise<DingdingCredential> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const saved: DingdingCredential = DingdingAppCredentialSchema.parse({
        ...input,
        robotCode: input.robotCode?.trim() || input.appKey,
        installationId: input.installationId ?? randomUUID(),
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      map[saved.appKey] = saved
      await this.writeMap(map)
      return saved
    })
  }

  /** Atomically overwrites an unreadable store with a single validated app entry. */
  overwriteWithApp(input: DingdingCredentialInput): Promise<DingdingCredential> {
    return this.serialized(async () => {
      const saved: DingdingCredential = DingdingAppCredentialSchema.parse({
        ...input,
        robotCode: input.robotCode?.trim() || input.appKey,
        installationId: input.installationId ?? randomUUID(),
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      await writeSealedConnectorCredentials(
        'Dingding',
        this.filePath,
        JSON.stringify({ version: 1, apps: { [saved.appKey]: saved } })
      )
      return saved
    })
  }

  updateApp(
    appKey: string,
    patch: DingdingCredentialPatch,
    expected?: (existing: DingdingCredential) => boolean
  ): Promise<DingdingCredential | null> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const existing = map[appKey]
      if (!existing || (expected && !expected(existing))) {
        return null
      }
      const next: DingdingCredential = DingdingAppCredentialSchema.parse({
        ...existing,
        ...patch,
        appKey,
        installationId: existing.installationId,
        updatedAt: patch.updatedAt ?? new Date().toISOString()
      })
      map[appKey] = next
      await this.writeMap(map)
      return next
    })
  }

  deleteApp(appKey: string): Promise<boolean> {
    return this.serialized(async () => {
      const map = await this.readMap()
      if (!(appKey in map)) {
        return false
      }
      delete map[appKey]
      await this.writeMap(map)
      return true
    })
  }

  deleteAppsForBot(botId: string): Promise<string[]> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const removed: string[] = []
      for (const [appKey, entry] of Object.entries(map)) {
        if (entry.botId === botId) {
          removed.push(appKey)
          delete map[appKey]
        }
      }
      if (removed.length > 0) {
        await this.writeMap(map)
      }
      return removed
    })
  }

  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    return inCredentialFileOrder(`${this.filePath}.mutation`, operation)
  }

  private async readMap(): Promise<Record<string, DingdingCredential>> {
    if (!(await credentialFileExists(this.filePath))) {
      return {}
    }
    const raw = await readFile(this.filePath)
    const token = await readStoredCredentialToken('Dingding', raw)
    if (!token) {
      return {}
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(token)
    } catch {
      throw new CredentialDecryptionError('Dingding')
    }
    const parsed = DingdingAppsFileSchema.safeParse(parsedJson)
    if (!parsed.success) {
      throw new CredentialDecryptionError('Dingding')
    }
    return { ...parsed.data.apps }
  }

  private async writeMap(apps: Record<string, DingdingCredential>): Promise<void> {
    if (Object.keys(apps).length === 0) {
      try {
        await unlink(this.filePath)
      } catch (error) {
        if (!isEnoentError(error)) {
          throw error
        }
      }
      return
    }
    const dir = dirname(this.filePath)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    try {
      await chmod(dir, 0o700)
    } catch {}
    const payload = JSON.stringify({ version: 1, apps })
    await writeEncryptedCredential('Dingding', this.filePath, payload)
    await restrictCredentialFileToOwner(this.filePath)
  }
}
