# CLAUDE.md — ERX（Orca）工程指南

> 仓库级 `/init` 速览，2026-12-20 基于 `main` @ `1d721512b6` 调研生成。
> **操作规则以 [AGENTS.md](./AGENTS.md) 为准**；本文件是地图与索引，不替代它。改动前先读完 AGENTS.md。

## 这是什么

- 0C 工作区产品语境里叫 **ERX**（父仓目录 `erx/`）；代码实体是开源 **Orca**——"Bots inside your agent IDE" 的并行 agentic 开发 IDE（Electron 桌面端 + CLI + 移动端 + 远程主机/云）。
- 仓库是 `stablyai/orca` 的 fork：`origin` = `git@github.com:0C-Tech/orca.git`，跟踪分支 `main`。调研基线 `1d721512b6`（2026-12-16，`fix(terminal-links): … (#70658)`）；之后新增了本文件与 `erx` 纳入父仓的记录，当前 HEAD 以 `git log -1` 为准。
- 包名、二进制、环境变量仍用上游名：`orca` / `orca-dev` / `orcad` / `ORCA_*`；目录改叫 `erx` 只是父仓命名，不要跟着改代码标识符。
- 许可证 MIT。产品介绍：[README.md](./README.md)，中文：[docs/readme/README.zh-CN.md](./docs/readme/README.zh-CN.md)。

## 技术栈

Electron 45 · electron-vite 6 · React 19 · TypeScript 7 · Tailwind 4 · Vitest 5；pnpm workspace（根 lockfile）。`package.json`：`engines.node = 24`、`packageManager = pnpm@12.18.0`；Bun 版本在 `config/.bun-version`（1.4.5）。
`mobile/`（Expo ~58 / React Native 0.88）与 `cloud/` 各自是独立 pnpm workspace + lockfile；`native/` 含 Rust Cargo 工程与各平台原生辅助。

## 目录地图

| 路径                                   | 作用                                                                                                                                                                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main/`                            | Electron 主进程：入口 `index.ts`；按领域分目录——`git/`、`ssh/`、`pty/`、`workspaces/`、`server/`、`daemon/`、`orcad/`、`dsh/`、`plugins/`、`persistence/`，以及大量 agent/provider 目录（`claude/`、`codex/`、`gemini/`、`cursor/`…） |
| `src/preload/`                         | `contextBridge` 暴露给 renderer 的带类型 API（`api-types.ts`、`api/`、`renderer/`…）                                                                                                                                                  |
| `src/renderer/src/`                    | React 渲染端：`app-shell/`、`components/`、`hooks/`、`store/`、`i18n/`、`runtime/`、`web/`                                                                                                                                            |
| `src/shared/`                          | 主/预加载/渲染/CLI 共用的类型与纯逻辑（大量单测所在）                                                                                                                                                                                 |
| `src/cli/`                             | `orca` CLI：入口 `index.ts` → `cli-main.ts`；worktree / terminal / browser / automations 等命令；文档在 `docs/site/content/docs/cli/`                                                                                                 |
| `src/main/orcad/` + `src/main/daemon/` | headless 服务 `orcad`（`orca serve` 默认 Node 运行时）与 terminal daemon                                                                                                                                                              |
| `src/packages/process-host/`           | pnpm workspace 包 `@orca/process-host`（子进程执行/取消）                                                                                                                                                                             |
| `cloud/`                               | 连接手机与桌面端的 relay / push / relay-edge 等；独立 workspace（命令在 `cloud/` 下跑）                                                                                                                                               |
| `mobile/`                              | Expo / React Native 伴侣 app；独立 workspace + lockfile（命令在 `mobile/` 下跑）                                                                                                                                                      |
| `native/`                              | Rust / 各平台原生辅助（menu-bar、`computer-use-*`、orca-terminal-host、`windows-*` …）                                                                                                                                                |
| `config/`                              | 构建 / 类型检查 / lint / CI 脚本与配置（大部分 package script 的实际实现）                                                                                                                                                            |
| `tests/`                               | Playwright E2E（`e2e/`）、component fixtures、工具                                                                                                                                                                                    |
| `docs/`                                | `STYLEGUIDE.md`、`development.md`、`agents-md-refs/`、`reference/`（插件）、`site/content/docs/`（官网 MDX 文档源）                                                                                                                   |
| `skills/`                              | 随仓库分发的 agent skills（orca-cli、orchestration、orca-plugin-authoring …）                                                                                                                                                         |

## 读代码前的心智模型

- 三层：`src/main`（privileged Electron 主进程 / Node 服务）↔ `src/preload`（contextBridge + typed API）↔ `src/renderer`（React UI）；跨层共用的放 `src/shared`。
- 远程优先：同一套代码要跑在本机、SSH 远程主机、远程 Orca Server（orcad）和云端 VM；不要假设进程/文件/凭据/网络只在本机。
- `src/main/*` 里有大量 agent/provider 集成目录，通用行为保持 provider-neutral，集成特有逻辑放各自目录。
- 「workspace」可能是 git worktree，也可能是普通文件夹 workspace——不要假设一定是 git worktree。
- 并行 worktree 是核心体验；`pnpm dev` 在 linked worktree 会用独立 profile 和端口（`out/dev-instance.json` 记 profile/userData）。
- 内置能力还包括 Orca Bots（Slack/Linear/GitHub 触发 agent）、native chat、automations、browser、plugins、mobile 配对。

## 常用命令

| 目的              | 命令                                                                                                                         |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 安装              | `pnpm install`；`pnpm -C mobile install --frozen-lockfile`（mobile 有独立 lockfile）                                         |
| 启动开发          | `pnpm dev`；临时干净 profile：`pnpm dev:fresh`；预置 profile：`pnpm dev:seed-profile`                                        |
| 跑单个测试        | `pnpm test <file> --maxWorkers=2`；`pnpm test:changed <path> --maxWorkers=2`                                                 |
| 类型检查          | `pnpm tc:node` / `pnpm tc:web` / `pnpm tc:cli`（**禁止裸 `tsc`**，含 `npx tsc` / `node_modules/.bin/tsc` / `pnpm exec tsc`） |
| 格式化            | `pnpm format`（`oxfmt --write .`）；迭代期只对改动文件跑 oxlint/oxfmt                                                        |
| 推送前            | `pnpm check:changed` 只跑一次（**永不 `--no-verify`**）                                                                      |
| 构建              | `pnpm build`；分项 `pnpm build:cli` / `pnpm build:electron-vite` / `pnpm build:native`；多数脚本开头会 `build:packages`      |
| 组件 fixture 截图 | `pnpm fixtures:shot <id>`（无需 Electron；见 `docs/agents-md-refs/component-fixtures.md`）                                   |

- `pnpm lint` / `pnpm typecheck` / `pnpm test` / `pnpm build` 是 [.github/CONTRIBUTING.md](./.github/CONTRIBUTING.md) 列出的 CI 同款全量检查，**不要在共享本机随手跑**。迭代期只跑 touched 的：`pnpm test <file> --maxWorkers=2`、`pnpm tc:*`、改动的文件跑 oxlint/oxfmt；CI 每次 push 都会跑全量。
- 检查失败先修因再重跑；同一检查连续失败两次就停下来报告。
- `tests/AGENTS.md` 的启动约定：测试与 agent 启动的应用一律 `ORCA_BACKGROUND_LAUNCH=1`。

## 硬性规则摘要（完整版见 [AGENTS.md](./AGENTS.md)）

- **绝不抢焦点**：测试和 agent 启动的应用一律 `ORCA_BACKGROUND_LAUNCH=1`；禁止 `show()` / `showInactive()` / `bringToFront()` / `app.focus()` / OS 激活；Orca UI 验证用 Playwright CDP 隐藏窗口截图，**不要用 computer-use**。改 launch-policy 代码后先重建再启动。
- **测试是例外**：只为静默回归代价高的逻辑加测试（parser、安全边界、持久化、并发不变量等），不为 UI 行为、wiring、mock 调用、文案、常量、timing 加测试；关键用户流走 `tests/e2e/golden-journeys`。
- **Renderer store**：用 `@/store/use-app-store-keys` 的 `useAppStoreKey` / `useAppStoreEntry` / `useAppStoreFields` 及其 When 版本做响应式读取，命令走 `appStoreActions`；改 store 读/写前读 `src/renderer/src/store/AGENTS.md`。
- **设计系统**：所有 UI 按 [docs/STYLEGUIDE.md](./docs/STYLEGUIDE.md)；token 唯一来源 `src/renderer/src/assets/main.css`；shadcn 原语在 `src/renderer/src/components/ui/`；不要新造颜色/字号/阴影。
- **四件一等公民**：任何改动都要考虑 跨平台（mac/linux/win）、远程主机、移动端、文件夹 workspace。改跨平台相关先读 [docs/agents-md-refs/cross-platform-support.md](./docs/agents-md-refs/cross-platform-support.md)；改 git/gh/source-control/review 先读 [docs/agents-md-refs/git-workflow.md](./docs/agents-md-refs/git-workflow.md)。
- **注释**：只在代码本身说不清时写，尽量一行「为什么」。
- **子目录规则**：`tests/AGENTS.md`、`tests/e2e/AGENTS.md`、`src/main/daemon/AGENTS.md`（daemon endpoint ownership 不变量）、`src/renderer/src/store/AGENTS.md`、`src/renderer/src/components/native-chat/composer/AGENTS.md`；进目录先读。
- 提交 / PR 要求见 [.github/CONTRIBUTING.md](./.github/CONTRIBUTING.md) 与 [.github/pull_request_template.md](./.github/pull_request_template.md)。

## 更多文档

- [AGENTS.md](./AGENTS.md) — 仓库级 agent 规则（权威）
- [docs/development.md](./docs/development.md) — 环境前置、dev profile、构建、troubleshooting
- [docs/STYLEGUIDE.md](./docs/STYLEGUIDE.md) — UI 设计系统
- `docs/agents-md-refs/` — cross-platform-support、git-workflow、test-antipatterns、component-fixtures、macos-daemon-tcc-attribution
- `docs/reference/` — 插件系统权威文档（plugin-authoring / manifest / host API / declarative UI …）
- `docs/site/content/docs/` — 面向用户的官网文档源（MDX；agents、cli、bots、remote-servers …）
- `docs/connectors/` — feishu-lark-beta、telegram 连接器说明
- `docs/bug-reproductions/`、`docs/telemetry/`、`docs/schemas/` — 复现记录、遥测、schema

## 与 0C 父仓的协作

- 在父仓 `0C-workspace` 里，这是 submodule `erx`：path `erx`、url `git@github.com:0C-Tech/orca.git`、branch `main`（2026-12-20 由 `orca/` 改名 `erx/` 纳入）。
- 标准流程：在 `erx/` 内改 → commit → `git push origin main` → 回父仓执行 `./sync-submodule.sh erx` 更新 gitlink 并推送父仓。子仓须 clean 且无未推送提交，脚本才会推进。
- 父仓其他约定（工作区文档走 mmm doc-index `place` 等）见父仓 `CLAUDE.md` / `AGENTS.md`。
- 上游项目是 stablyai/orca；本 fork 没有配置 upstream remote（只有 origin），需要同步上游时自行 `git remote add upstream https://github.com/stablyai/orca.git`。

## 调研状态

本文来自静态阅读源码/文档与 git 状态；未运行 `pnpm dev`、测试或构建。本地已有 `node_modules/` 与 `out/`。
