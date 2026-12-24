// Lazy host installer for DingTalk: loads zero service/Stream modules and opens zero files until
// a DingTalk app is configured or setup starts. Mirrors installLarkHost.
import {
  installLocalConnectorHost,
  type InstalledLocalConnectorHost
} from '../connector-cloud/local-connector-host-lifecycle'
import { defaultDingdingCredentialStorePath } from './dingding-credential-store'
import type { DingdingHostService, DingdingHostServiceDeps } from './dingding-host-service'
export type { DingdingHostService } from './dingding-host-service'
import { dingdingConnectorOn, onDingdingConnectorSwitched } from './dingding-switch'

export type InstallDingdingHostOptions = {
  deps: DingdingHostServiceDeps
  onInstance: (service: DingdingHostService | null) => void
  isEnabled?: () => boolean
  loadService?: () => Promise<{
    DingdingHostService: new (deps: DingdingHostServiceDeps) => DingdingHostService
  }>
}

export type InstalledDingdingHost = InstalledLocalConnectorHost<DingdingHostService>

export function installDingdingHost(options: InstallDingdingHostOptions): InstalledDingdingHost {
  const isEnabled = options.isEnabled ?? options.deps.isEnabled ?? dingdingConnectorOn
  const load = options.loadService ?? (() => import('./dingding-host-service'))
  const credentialFilePath = () =>
    options.deps.credentialStore?.path ??
    defaultDingdingCredentialStorePath(options.deps.userDataPath)

  return installLocalConnectorHost({
    tag: 'dingding',
    isEnabled,
    hasConfiguredRecords: () =>
      options.deps.getBots().some((bot) => (bot.dingdingApps?.length ?? 0) > 0),
    credentialFilePath,
    createService: async () => {
      const { DingdingHostService: ServiceCtor } = await load()
      return new ServiceCtor({ ...options.deps, isEnabled })
    },
    onInstance: options.onInstance,
    onStateChanged: options.deps.onStateChanged,
    watchEnabled: onDingdingConnectorSwitched
  })
}
