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

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    'auth.status': { input: Record<string, never>; output: AuthStatus }
    'auth.login': {
      input: { employeeNo: string; password: string }
      output: LoginResult
    }
    'auth.logout': { input: Record<string, never>; output: { loggedIn: false } }
  }
}
