// Pure helpers for the 0C login panel worker. Kept apart from the worker so they can be exercised
// without 0tan.
export const TEN_DAYS_MS = 10 * 24 * 60 * 60 * 1000
export const JWT_SECRET_KEY = 'jwt'
export const SESSION_STORAGE_KEY = 'session'

/**
 * Decode a JWT payload. The worker never trusts it for authorization (0C verifies the token);
 * it only reads the claims 0C put there to show a name and to know when the token stops working.
 */
export function jwtPayload(token) {
  try {
    const part = String(token).split('.')[1]
    if (!part) {
      return null
    }
    const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
    return payload && typeof payload === 'object' ? payload : null
  } catch {
    return null
  }
}

/** Epoch ms from the JWT's `exp`, or 0 when the token has no readable expiry. */
export function jwtExpiryMs(token) {
  const exp = jwtPayload(token)?.exp
  return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : 0
}

/**
 * What the client treats as the end of the session: the earlier of the JWT's own expiry and
 * 10 days after login. A token that lasts longer is still forgotten after 10 days.
 */
export function clientExpiresAt(token, loginAt) {
  const expires = jwtExpiryMs(token)
  if (expires <= 0) {
    return 0
  }
  return Math.min(expires, loginAt + TEN_DAYS_MS)
}

/** The session view the panel renders, without the token. */
export function sessionView(body, token, loginAt) {
  const payload = jwtPayload(token) ?? {}
  const profile = body?.profile && typeof body.profile === 'object' ? body.profile : {}
  const strings = (value) =>
    Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []
  return {
    employeeNo: String(profile.employeeNo ?? payload.employeeNo ?? body?.employeeNo ?? ''),
    employeeName: String(profile.employeeName ?? payload.userName ?? ''),
    roles: strings(body?.roles ?? payload.roles),
    departments: strings(body?.departments ?? payload.departments),
    expiresAt: clientExpiresAt(token, loginAt)
  }
}

/** True when a saved token and its session metadata may still be used. */
export function sessionUsable(session, token, now) {
  if (!session || typeof session !== 'object' || typeof token !== 'string' || token === '') {
    return false
  }
  if (typeof session.expiresAt !== 'number' || !Number.isFinite(session.expiresAt)) {
    return false
  }
  const tokenExpiry = jwtExpiryMs(token)
  if (tokenExpiry <= 0) {
    return false
  }
  return session.expiresAt > now && tokenExpiry > now
}

/** A readable error from a 0C failure body (SceneException uses `message`). */
export function errorMessage(body, status) {
  for (const candidate of [body?.message, body?.error, body?.detail]) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim()
    }
  }
  return `登录失败（HTTP ${status}）`
}
