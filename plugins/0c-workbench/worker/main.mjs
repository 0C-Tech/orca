// 0C login worker. The panel has no network: it asks this worker over `plugin.request`.
// The JWT 0C returns is kept only in Orca's encrypted plugin secrets; the panel never sees it.
import {
  JWT_SECRET_KEY,
  SESSION_STORAGE_KEY,
  clientExpiresAt,
  errorMessage,
  jwtPayload,
  sessionUsable,
  sessionView
} from './session.mjs'

const DEFAULT_API_BASE_URL = 'https://test-hx.0tan.com'
const LOGIN_TIMEOUT_MS = 20_000

async function apiBaseUrl(orca) {
  const configured = String((await orca.settings.get('apiBaseUrl')) ?? '').trim()
  return (configured || DEFAULT_API_BASE_URL).replace(/\/+$/, '')
}

async function secretsWritable(orca) {
  try {
    const result = await orca.host.call('secrets.protection', {})
    return result?.status !== 'unavailable'
  } catch {
    // Older hosts have no protection probe; let secrets.set decide.
    return true
  }
}

async function clearSession(orca) {
  await orca.secrets.delete(JWT_SECRET_KEY)
  await orca.storage.delete(SESSION_STORAGE_KEY)
}

async function readJson(response) {
  try {
    return await response.json()
  } catch {
    return null
  }
}

/** @param {import('orca/worker').PluginWorkerOrcaApi} orca */
export default async function activate(orca) {
  orca.panels.handle('auth.status', async () => {
    const token = await orca.secrets.get(JWT_SECRET_KEY)
    const session = await orca.storage.get(SESSION_STORAGE_KEY)
    if (!token) {
      return { loggedIn: false, reason: 'signed-out' }
    }
    if (!sessionUsable(session, token, Date.now())) {
      await clearSession(orca)
      return { loggedIn: false, reason: 'expired' }
    }
    return { loggedIn: true, session }
  })

  orca.panels.handle('auth.login', async (input) => {
    const employeeNo = typeof input?.employeeNo === 'string' ? input.employeeNo.trim() : ''
    const password = typeof input?.password === 'string' ? input.password : ''
    if (!employeeNo) {
      return { ok: false, message: '请输入 0C 工号或姓名' }
    }
    if (!password) {
      return { ok: false, message: '请输入密码' }
    }

    if (!(await secretsWritable(orca))) {
      return { ok: false, message: '这台电脑无法安全保存登录凭据（系统钥匙串不可用），已取消登录' }
    }

    let response
    try {
      response = await fetch(`${await apiBaseUrl(orca)}/api/public/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ employeeNo, password, client: 'erx' }),
        signal: AbortSignal.timeout(LOGIN_TIMEOUT_MS)
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      return { ok: false, message: `无法连接 0C：${reason}` }
    }

    const body = await readJson(response)
    if (!response.ok) {
      return { ok: false, message: errorMessage(body, response.status) }
    }

    const token = typeof body?.token === 'string' ? body.token : ''
    const loginAt = Date.now()
    if (!token || clientExpiresAt(token, loginAt) <= loginAt || !jwtPayload(token)) {
      return { ok: false, message: '0C 的登录响应里没有可用的 JWT，已拒绝保存' }
    }

    const session = sessionView(body, token, loginAt)
    await orca.secrets.set(JWT_SECRET_KEY, token)
    await orca.storage.set(SESSION_STORAGE_KEY, session)
    return { ok: true, session }
  })

  orca.panels.handle('auth.logout', async () => {
    await clearSession(orca)
    return { loggedIn: false }
  })
}
