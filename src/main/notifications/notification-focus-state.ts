import { isAppSilencedByMacosFocus } from './macos-focus-state'
import { getMacosNotificationBundleId } from './macos-notification-bundle-id'
import { isAppSilencedByWindowsFocusAssist } from './windows-focus-state'
import { getWindowsNotificationAppUserModelId } from './windows-notification-app-user-model-id'

/** True when a system Focus may silence 0tan's notifications, so 0tan must not play their sound. */
export async function isOrcaSilencedByFocus(): Promise<boolean> {
  if (process.platform === 'darwin') {
    return isAppSilencedByMacosFocus(getMacosNotificationBundleId())
  }
  if (process.platform === 'win32') {
    return isAppSilencedByWindowsFocusAssist(getWindowsNotificationAppUserModelId())
  }
  return false
}
