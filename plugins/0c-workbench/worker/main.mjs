// 0C login worker. The panel has no network: it asks this worker over `plugin.request`.
// The JWT 0C returns is kept only in Orca's encrypted plugin secrets; the panel never sees it.
import { readFileSync } from 'node:fs'
import {
  JWT_SECRET_KEY,
  SESSION_STORAGE_KEY,
  clientExpiresAt,
  errorMessage,
  jwtPayload,
  sessionUsable,
  sessionView
} from './session.mjs'

// Written by the client build (ERX_ENV=test|prod): the URL is fixed per build, not a client setting.
const CLIENT_ENV = JSON.parse(readFileSync(new URL('../env.json', import.meta.url), 'utf8'))
const REQUEST_TIMEOUT_MS = 20_000
const WORKBENCH_CLIENT_HEADER = { 'X-0C-Client': 'erx' }

function apiBaseUrl() {
  return String(CLIENT_ENV.apiBaseUrl).replace(/\/+$/, '')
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
      response = await fetch(`${apiBaseUrl()}/api/public/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ employeeNo, password, client: 'erx' }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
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

  orca.panels.handle('workbench.tasks', async () => {
    const token = await orca.secrets.get(JWT_SECRET_KEY)
    if (!token) {
      return { ok: false, reason: 'not-logged-in' }
    }
    const base = apiBaseUrl()
    let response
    try {
      response = await fetch(`${base}/api/home/tasks`, {
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          ...WORKBENCH_CLIENT_HEADER
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
    } catch (error) {
      return {
        ok: false,
        reason: 'error',
        message: `无法连接 0C：${error instanceof Error ? error.message : String(error)}`
      }
    }
    if (response.status === 401) {
      await clearSession(orca)
      return { ok: false, reason: 'unauthorized' }
    }
    const body = await readJson(response)
    if (!response.ok) {
      return { ok: false, reason: 'error', message: errorMessage(body, response.status) }
    }
    const rows = Array.isArray(body?.tasks) ? body.tasks : []
    return {
      ok: true,
      employeeNo: typeof body?.employeeNo === 'string' ? body.employeeNo : '',
      tasks: rows.map((task) => ({
        taskCode: String(task?.taskCode ?? ''),
        label: String(task?.label ?? ''),
        badgeCount: Number.isFinite(Number(task?.badgeCount)) ? Number(task.badgeCount) : 0,
        href: task?.navigableRoute ? `${base}${String(task.navigableRoute)}` : null
      })),
      degraded: Array.isArray(body?.degraded) ? body.degraded.length : 0
    }
  })
}
