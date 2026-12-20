import { atom, Badge, Button, Heading, Input, plugin, read, Row, set, Stack, Text } from 'orca'
import type { SessionView } from './protocol'

const checking = atom(true)
const busy = atom(false)
const session = atom<SessionView | null>(null)
const employeeNo = atom('')
const password = atom('')
const error = atom<string | null>(null)
const notice = atom<string | null>(null)

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function formatLocal(ms: number): string {
  return new Date(ms).toLocaleString('zh-CN', { hour12: false })
}

async function refresh(): Promise<void> {
  try {
    const status = await plugin.request('auth.status', {})
    set(session, status.loggedIn ? status.session : null)
    if (!status.loggedIn && status.reason === 'expired') {
      set(notice, '登录已过期，请重新登录')
    }
    if (!status.loggedIn && status.reason === 'protected-unavailable') {
      set(notice, '这台电脑的系统钥匙串不可用，无法保存登录凭据')
    }
  } catch (cause) {
    set(error, `读取登录状态失败：${messageOf(cause)}`)
  } finally {
    set(checking, false)
  }
}

async function signIn(): Promise<void> {
  if (read(busy)) {
    return
  }
  set(error, null)
  set(notice, null)
  const account = read(employeeNo).trim()
  const secret = read(password)
  if (!account) {
    set(error, '请输入 0C 工号或姓名')
    return
  }
  if (!secret) {
    set(error, '请输入密码')
    return
  }
  set(busy, true)
  try {
    const result = await plugin.request('auth.login', { employeeNo: account, password: secret })
    if (!result.ok) {
      set(error, result.message)
      return
    }
    set(session, result.session)
    set(password, '')
  } catch (cause) {
    set(error, messageOf(cause))
  } finally {
    set(busy, false)
  }
}

async function signOut(): Promise<void> {
  if (read(busy)) {
    return
  }
  set(busy, true)
  set(error, null)
  try {
    await plugin.request('auth.logout', {})
    set(session, null)
    set(password, '')
    set(notice, '已退出登录，本机保存的 JWT 已删除')
  } catch (cause) {
    set(error, messageOf(cause))
  } finally {
    set(busy, false)
  }
}

export default function Panel() {
  if (read(checking)) {
    return (
      <Stack gap="sm">
        <Heading>0C 登录</Heading>
        <Text muted>正在检查登录状态…</Text>
      </Stack>
    )
  }

  const current = read(session)
  if (!current) {
    return (
      <Stack gap="md">
        <Stack gap="xs">
          <Heading>登录 0C</Heading>
          <Text muted size="sm">
            登录基础业务平台后，JWT 只保存在这台电脑的 Orca 加密凭据里，有效期 10 天。
          </Text>
        </Stack>
        {read(notice) ? <Text tone="warning">{read(notice)}</Text> : null}
        <Stack gap="sm">
          <Input
            label="工号或姓名"
            placeholder="例如：1001 或 张三"
            value={read(employeeNo)}
            onChange={(value) => set(employeeNo, value)}
            disabled={read(busy)}
          />
          <Input
            label="密码"
            type="password"
            value={read(password)}
            onChange={(value) => set(password, value)}
            onSubmit={() => void signIn()}
            disabled={read(busy)}
          />
        </Stack>
        {read(error) ? <Text tone="danger">{read(error)}</Text> : null}
        <Row>
          <Button variant="solid" onPress={() => void signIn()} disabled={read(busy)}>
            {read(busy) ? '正在登录…' : '登录'}
          </Button>
        </Row>
        <Text muted size="xs">
          0C 地址可在 Orca 设置 → 插件 → 0C 工作台里修改。
        </Text>
      </Stack>
    )
  }

  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>0C 账号</Heading>
        <Badge tone="success">已登录</Badge>
      </Row>
      <Stack gap="xs">
        <Text weight="semibold">{current.employeeName || current.employeeNo}</Text>
        <Text muted size="sm">
          工号 {current.employeeNo}
        </Text>
        <Text muted size="sm">
          角色 {current.roles.length > 0 ? current.roles.join('、') : '—'}
        </Text>
        <Text muted size="xs">
          JWT 有效期至 {formatLocal(current.expiresAt)}
        </Text>
      </Stack>
      {read(notice) ? <Text tone="success">{read(notice)}</Text> : null}
      {read(error) ? <Text tone="danger">{read(error)}</Text> : null}
      <Row>
        <Button variant="ghost" onPress={() => void signOut()} disabled={read(busy)}>
          退出登录
        </Button>
      </Row>
    </Stack>
  )
}

export function setup(): void {
  void refresh()
}
