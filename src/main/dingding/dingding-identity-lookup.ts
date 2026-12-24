// Owner pairing completion for the local DingTalk connector: the first owner is recorded on the
// credential (CAS on the same installation) and then mirrored on the bot's dingdingApps entry.
import { botDingdingApps, type Bot } from '../../shared/bot-types'
import type { DingdingCredential, DingdingCredentialPatch } from './dingding-credential-store'

export function dingdingOwnerStaffId(
  bot: Pick<Bot, 'dingdingApps'>,
  appKey: string,
  credential?: Pick<DingdingCredential, 'ownerStaffId'> | null
): string | undefined {
  return (
    credential?.ownerStaffId ??
    botDingdingApps(bot).find((entry) => entry.appKey === appKey)?.ownerStaffId
  )
}

export type DingdingOwnerPairingHost = {
  updateAppMetadata: (
    appKey: string,
    patch: DingdingCredentialPatch,
    expected?: (existing: DingdingCredential) => boolean
  ) => Promise<DingdingCredential | null>
}

export type DingdingOwnerPairedListener = (
  botId: string,
  appKey: string,
  ownerStaffId: string,
  ownerName?: string
) => Promise<void> | void

export async function completeDingdingOwnerPairing(
  host: DingdingOwnerPairingHost,
  app: DingdingCredential,
  ownerStaffId: string,
  ownerName?: string,
  onOwnerPaired?: DingdingOwnerPairedListener
): Promise<boolean> {
  const updated = await host.updateAppMetadata(
    app.appKey,
    { ownerStaffId, ...(ownerName ? { ownerName } : {}) },
    (existing) =>
      existing.installationId === app.installationId &&
      existing.botId === app.botId &&
      existing.appSecret === app.appSecret &&
      !existing.ownerStaffId
  )
  if (!updated) {
    return false
  }
  await onOwnerPaired?.(app.botId, app.appKey, ownerStaffId, ownerName)
  return true
}
