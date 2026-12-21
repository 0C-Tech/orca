# 0C 工作台（Orca 插件）

在 Orca 的侧栏面板里登录 0C（基础业务平台）：工号/姓名 + 密码 → `POST /api/public/auth/login`
（`client: "erx"`）→ JWT **只保存到本机 Orca 的插件加密凭据**（`secrets`，OS keyring），
客户端记录的有效期 = `min(JWT exp, 登录时刻 + 10 天)`。面板不接触 token，worker 也不把 token 发给面板。

## 组成

| 文件                 | 作用                                                                        |
| -------------------- | --------------------------------------------------------------------------- |
| `orca-plugin.json`   | 插件清单（`trusted-worker`：一个侧栏 panel + worker）                       |
| `src/panel.tsx`      | 登录页 / 已登录页（Orca declarative components，无构建步骤）                |
| `src/protocol.ts`    | panel ↔ worker 的三个请求契约：`auth.status` / `auth.login` / `auth.logout` |
| `worker/main.mjs`    | 登录、读状态、退出；JWT 存 `secrets`，员工信息存 `storage`                  |
| `worker/session.mjs` | 纯函数：JWT 过期时间、10 天上限、会话有效性                                 |

## 0C 侧前提

登录请求里带 `client: "erx"`，0C 的 `PublicAuthController` 会走 `AuthFacade.loginForErxClient`，为 ERX 客户端
签发 **10 天有效的 JWT**（`jwt.erx-login-expiration-ms`，默认 `864000000`）；浏览器登录
仍保持原来的 24 小时。没有这一改动时 0C 只发 24 小时 JWT，客户端会在 JWT 真正过期后立即要求重新登录
（不会把过期 token 当作有效）。

## 本地使用

```sh
# 在插件目录里（需要已安装 Orca 桌面端 CLI）
orca plugin dev watch .     # 加载、写 .orca/types 并热重载；面板出现在右侧栏「0C 登录」
orca plugin validate .      # 清单校验
```

**环境地址由打包时确定，客户端没有可配置项**：打包（`electron-vite build`）读 `ERX_ENV=test|prod`，写成
`plugins/0c-workbench/env.json`（`test` → `https://test-hx.0tan.com`，`prod` → `https://hx.0tan.com`），
worker 只读这份构建产物；没设 `ERX_ENV` 或值未知时构建直接失败。

```sh
ERX_ENV=test pnpm build:desktop:assets   # 或 ERX_ENV=prod
```

本地开发前先生成一次：`node config/scripts/erx/write-client-env.mjs test`（`env.json` 已 gitignore）。

## 行为

- 打开面板先 `auth.status`：没有 token 显示登录表单；token 或客户端 10 天上限过期 → 清除并提示重新登录。
- 登录成功：JWT → `secrets.set('jwt', …)`；`{employeeNo, employeeName, roles, departments, expiresAt}` →
  `storage.set('session', …)`。面板只显示姓名、工号、角色、到期时间和「退出登录」。
- 退出：删除 secret 与 session，不保留副本。密码不落盘、不写日志。
- 保存前检查 `secrets.protection`：`unavailable`（系统钥匙串不可用）时拒绝登录，而不是明文存盘。
- 不自动续期：10 天到了就要重新登录（重新走 0C 登录）。密码错误等 0C 的 `message` 原样显示。
