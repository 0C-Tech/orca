import { join } from 'node:path'

/** Holds the PID of a 0tan that installs an update as it exits and does not come back by itself. */
export function getQuitInstallMarkerPath(userDataPath: string): string {
  return join(userDataPath, 'orca-quit-install-pid')
}
