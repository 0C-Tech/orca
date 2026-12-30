import { installDingdingHost } from '../../dingding/dingding-host-install'
import { runtimeConversationHost } from '../../external-conversations/external-conversation-runtime-host'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../orca-runtime'

export function installRuntimeDingdingHost(
  runtime: OrcaRuntimeService,
  store: Store,
  userDataPath: string
): () => void {
  const dingdingInstall = installDingdingHost({
    deps: {
      userDataPath,
      getBots: () => store.getBots(),
      seam: () => runtime.parts.bots.getExternalConversationSeam(),
      host: () => runtimeConversationHost(runtime),
      onStateChanged: () => runtime.parts.bots.notifyBotsChanged({ kinds: ['settings'] }),
      onOwnerPaired: async (botId, appKey, ownerStaffId, ownerName) => {
        await runtime.parts.bots.records
          .update(botId, (saved) => ({
            dingdingApps: (saved.dingdingApps ?? []).map((entry) =>
              entry.appKey === appKey
                ? {
                    ...entry,
                    ownerStaffId,
                    ...(ownerName ? { ownerName } : {})
                  }
                : entry
            )
          }))
          .catch(() => undefined)
      }
    },
    onInstance: (service) => {
      runtime.parts.bots.dingdingHost = service
    }
  })
  runtime.parts.bots.dingdingHostLifecycle = dingdingInstall
  return () => {
    runtime.parts.bots.dingdingHostLifecycle = null
    dingdingInstall.stop()
  }
}
