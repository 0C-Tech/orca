---
name: 0c-erp-capabilities
description: >-
  Use for any 0C（基础业务平台 / ERP）request from ERX — 查 PO、查叫产单、查排产任务、拆单/合单/超额备货、
  提交待审核的送货计划/客户 PO/叫产计划、撤回自己的待审核申请、解析「[标签]单号」实体引用。
  Discovers capabilities with the `0c-erp` MCP server (5 meta tools) and executes only through `use`;
  never calls a business REST endpoint directly.
---

# 0C 能力通用调用（MCP 五工具）

0C 的能力只有一个发现面和一个执行面：MCP server `0c-erp`（`POST /api/metadata/mcp`）。
工具固定五个，**不随能力数量增长**：`search`、`get_details`、`use`、`batch_use`、`list_categories`。

```
search（自然语言找能力） → get_details（看参数 schema） → use（执行） → 读结果
```

## 0. 先确认连接

没有 `0c-erp` 工具时，如实告诉用户：本机 0tan 还没配置/启用 MCP server「0c-erp」（host 级配置）。
地址由客户端打包时的环境决定（`test` → `https://test-hx.0tan.com/api/metadata/mcp`，`prod` → `https://hx.0tan.com/api/metadata/mcp`），
客户端没有地址设置项；header 用用户本人的 `Authorization: SK …` 或登录 JWT `Bearer …`，并带 `X-0C-Client: erx`。
**不要**自己拼 HTTP 请求绕过 MCP。

## 1. search

`search { query, limit?, category? }` —— query 是用户的话（如「大 PO 余额查询」）。
候选自带 `operation_id`（形如 `local:hx.query-po`）、`description`、`kind`。按 description/触发词挑最合适的。
`category` 过滤前可先 `list_categories`。结果为空 → 如实说系统暂不支持，可试 `hx.capability-search`
（能力目录搜索）或换个说法。

## 2. get_details

`get_details { operation_id }` 或 `{ operation_ids: [...] }` —— 看 `arguments_schema`、`read_only`、`risk_level`、
`known_pitfalls`。**不确定参数名/必填/类型时一定先看这里，不要凭猜**。

## 3. use

`use { operation_id, arguments, submittedBy?, idempotencyKey?, search_id? }`

- `operation_id` 用 search 候选里那个（含 `local:` 前缀）。
- `arguments` 严格按 schema；数字用 JSON number，时间 ISO 格式。
- `idempotencyKey`：**同一操作意图复用同一个 key**（防网络重试重复提交），全新操作新生成 UUID。
- `submittedBy`：当前用户；仅审计，权限看认证凭据。

### 结果怎么讲

| 结果                                               | 话术                                                                 |
| -------------------------------------------------- | -------------------------------------------------------------------- |
| `ok:true, kind:"READ_ONLY", data`                  | 按 data 字段精确回答；字段为 null 说「系统未记录」                   |
| `ok:true, kind:"PENDING_WRITE", data.submissionId` | 「已提交待审核（单号 sub_…），管理员审核执行后生效」→ **结束本回合** |
| `ok:false, error` + `message`                      | 按 message 反问用户补参/改参，或如实说明失败                         |
| 能力搜不到 / `capability_not_found`                | 说明无权限或不支持，不要重试或猜 operation_id                        |

**提交即完成**：拿到 `submissionId` 就结束，不要轮询/翻页去「确认导入完成」。用户主动问进度时，
用 `hx.entity-get { label: "待审核申请", id: "sub_…" }` 查一次状态
（PENDING 待审核 / EXECUTED 已执行 / FAILED 失败 / REJECTED 已拒绝 / WITHDRAWN 已撤回）。

### 写入硬规则

- 写入类（`PENDING_WRITE`）**只能**经 `use` 落待审核；绝不试图直接调业务 REST，也绝不说「已生效」。
- **执行前用中文复述要提交的关键参数**（数量/桶位/日期/原因等），用户确认后再调 `use`；一次只做一个写操作。
- 可用 `hx.agent-withdraw-submission { submissionId, reason? }` 撤回本人的 PENDING 申请（先复述单号确认）。
- 批量提交优先用 `*-batch` 能力（一单多组、少 N-1 次审批）。

### 实体引用与查清单

- 用户消息里的 `（[中文标签]单号）` 是实体引用：`hx.entity-get { label, id }` 取详情，只回答返回的字段。
- 需要全量清单 → `hx.entity-list { label, q:"", page:1, size:100 }`，`hasMore=false` 才停；不要用 search 反复猜。
- 实体标签取能力目录里的 `label`。

## 4. batch_use

`batch_use { calls: [{ call_id, operation_id, arguments }] }`（≤20），每条独立应答。只在**多条互不依赖的
只读查询**或批量提交时用；写操作仍逐条向用户复述确认。

## 5. 没权限 / 看不见

ERX 的能力**按你的角色暴露**：目录里看不到的就是没权限。不要重试、不要换猜 `operation_id`、不要问别人借凭据。
需要该能力时请用户到 0C 权限控制台申请授权。
