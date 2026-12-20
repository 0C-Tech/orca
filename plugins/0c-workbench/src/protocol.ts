// The panel ↔ worker contract for the 0C login panel. Types only; nothing here runs.
export type SessionView = {
  employeeNo: string
  employeeName: string
  roles: string[]
  departments: string[]
  /** Epoch ms. Never more than 10 days after login. */
  expiresAt: number
}

export type AuthStatus =
  | { loggedIn: true; session: SessionView }
  | { loggedIn: false; reason?: 'expired' | 'signed-out' | 'protected-unavailable' }

export type LoginResult = { ok: true; session: SessionView } | { ok: false; message: string }

export type WorkbenchTask = {
  taskCode: string
  label: string
  badgeCount: number
  /** Full 0C URL of navigableRoute, or null when the task needs an object first. */
  href: string | null
}

export type WorkbenchResult =
  | { ok: true; employeeNo: string; tasks: WorkbenchTask[]; degraded: number }
  | {
      ok: false
      reason: 'not-logged-in' | 'unauthorized' | 'error'
      message?: string
    }

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    'auth.status': { input: Record<string, never>; output: AuthStatus }
    'auth.login': {
      input: { employeeNo: string; password: string }
      output: LoginResult
    }
    'auth.logout': { input: Record<string, never>; output: { loggedIn: false } }
    'workbench.tasks': { input: Record<string, never>; output: WorkbenchResult }
  }
}
