# DingTalk (钉钉) Connector

> **Scope:** a local-only connector for DingTalk **internal enterprise apps with a robot** using **Stream mode** (an outbound WebSocket). Credentials stay on your computer or paired `orca serve` / `orcad` host, encrypted when the host has a secret store, and are never sent to 0tan Cloud. No public IP, domain, or reverse proxy is needed.

## Prerequisites

- A 0tan desktop or paired server build with the local DingTalk connector (on by default).
- A DingTalk organization where you can create an **internal enterprise app** (`企业内部应用`). Custom group-robot webhooks **cannot** be used: they only send messages and never receive them.
- At least one test group (to check `@mention`), optionally a teammate to verify **Who can ask**.

## Create the app with the DingTalk CLI (dws)

DingTalk's official **dws** CLI can create the robot app without the developer console. The 0tan setup dialog shows the same commands with copy buttons.

```bash
# macOS / Linux (Gitee mirror; the installer also looks for DWS_GITEE_REPO)
curl -fsSL https://gitee.com/DingTalk-Real-AI/dingtalk-workspace-cli/raw/main/scripts/install.sh | DWS_GITEE_REPO=DingTalk-Real-AI/dingtalk-workspace-cli sh
# Windows PowerShell
$env:DWS_GITEE_REPO='DingTalk-Real-AI/dingtalk-workspace-cli'; irm https://gitee.com/DingTalk-Real-AI/dingtalk-workspace-cli/raw/main/scripts/install.ps1 | iex

dws auth login --device                      # scan the QR code, pick the organization
dws dev app robot submit --name 我的机器人 --robot-name 我的机器人 --desc "钉钉机器人" --yes --format json
# -> taskId. Poll until status is SUCCESS; the reply has unifiedAppId.
dws dev app robot result --task-id <taskId> --format json
# clientId = AppKey, clientSecret = AppSecret
dws dev app credentials get --unified-app-id <unifiedAppId> --format json
```

`--name` (the app name) accepts only Chinese/English letters and digits — no spaces; `--robot-name` is the display name people see in DingTalk. The robot app is created in **Stream** mode and its first version is auto-released, so pasting the credentials into 0tan connects right away.

After **Connect**, the connector asks for pairing: open the robot's direct chat in DingTalk and send `pair <code>` (the code is on the card, good for 10 minutes). The card polls the host and flips to Connected on its own once the message arrives — no need to click **Check again**. The robot must receive the message through its **CALLBACK** Stream subscription; 0tan's gateway request uses `CALLBACK` (not the `kCallback` spelling) because DingTalk silently delivers no robot messages to the latter.

## Create the DingTalk app

1. Open the [DingTalk developer console](https://open.dingtalk.com) → **应用开发 → 企业内部应用** and create an app (use your 0tan bot's name).
2. In **基础信息 → 凭证与基础信息**, copy the **AppKey** (clientId) and **AppSecret** (clientSecret).
3. In **应用能力 / 添加应用能力**, enable **机器人**.
4. In **机器人 → 消息接收模式**, choose **Stream 模式** (do **not** choose HTTP callback). Under event subscription add the **机器人消息** callback (`/v1.0/im/bot/messages/get`). Stream mode is outbound only: 0tan opens the connection, and DingTalk pushes callbacks over it.
5. Add the DingTalk permissions the console asks for the robot to receive/send messages (for example message send APIs and the robot message event). Permission names change over time — follow what the console currently shows; a missing scope usually returns a readable `code: message` when connecting or sending.
6. Go to **版本管理与发布**, create a version and publish it. An unpublished or out-of-organization app cannot be added to employees' chats.
7. In 0tan open **Connectors → Add connector → DingTalk**, paste **AppKey** and **AppSecret**, and optionally **robotCode** (defaults to the AppKey when empty — it is the robot identity DingTalk's send APIs expect). Click **Connect**.
8. 0tan validates the AppKey/AppSecret against DingTalk's access-token API and the Stream gateway before saving anything. Failures show DingTalk's own `code: message` and never echo the AppSecret. On success the app row shows its connection state and a pairing prompt if it has no owner yet.
9. Add the robot to a group (**群设置 → 机器人 → 添加机器人 → 企业内部机器人**) or open a direct chat with it. Send the `pair <code>` message shown in 0tan from that direct chat once: this pairs you as the owner. Until then every other sender is told to ask the owner for access and no agent session is created.

## Using the bot

- **Direct messages** and group **@mentions** reach your bot's agent. In a group, messages that do not mention the robot are ignored.
- **No threads:** DingTalk groups have no thread concept. Every group shares one 0tan conversation per DingTalk conversation id; each direct chat keeps its own conversation. A follow-up in the same chat continues the same context.
- **Who can ask:** the paired owner, plus members listed under **Who can ask** in 0tan (`source=dingding`, member id = the sender's DingTalk `senderStaffId`). Everyone else gets one short decline and never reaches the agent.
- **Reliability:** callbacks are acknowledged immediately and processed asynchronously. Message ids are de-duplicated persistently, and messages older than a few minutes (for example after a restart) are dropped. Replies try the callback's short-lived `sessionWebhook` first and fall back to DingTalk's active robot send APIs when it expires. Long answers are split into ordered Markdown chunks instead of being truncated.
- **Stream reconnect:** if the network drops or the computer wakes up, the Stream reconnects with exponential backoff capped at 60 seconds. The app row shows Connecting / Connected / Reconnecting / Disconnected and the recent state history.
- **Disconnect:** each app row has **Remove from …**. This closes the Stream, deletes the saved AppKey/AppSecret from the host, clears that app's links and message de-duplication state, and removes its **Who can ask** members. Removing the bot also clears every DingTalk app it owned. It does not delete the app in DingTalk.

## Troubleshooting

- **Disconnected / failed, retrying** — network or firewall blocking the Stream WebSocket, or the app is disabled/unpublished. Check the app's version status and verify outbound access to `api.dingtalk.com`.
- **Disconnected with an auth error** — DingTalk rejected the saved credentials (wrong AppSecret, deleted app, rotated secret). Use **Update credentials** on the row and paste the current AppKey/AppSecret.
- **Connecting fails with a DingTalk `code: message`** — the dialog shows the code and message returned by the token or gateway API. A missing permission, wrong AppKey/AppSecret, or unpublished app is reported there.
- **Pairing needed** — send the displayed `pair <code>` message by direct message to the robot. Pairing only works in a direct chat; ask the owner to add you under **Who can ask** for a group.
- **Messages come in but nothing is answered** — check the bot has an owner, the sender is the owner or listed under **Who can ask**, and the app is still connected on the computer running 0tan (`orcad` needs to be running for a server host). Check the reply appears in the same DingTalk conversation the message came from.
- **Diagnostics** — to report a problem include: the computer (desktop / server), the app's connection state and recent state transitions (`wsState`, `wsHistory`), the last API errors (`apiErrors`: time, path, HTTP status, code, message) and the masked AppKey (`ding_****wxyz`). Interactive cards, attachments and a one-click redacted diagnostics export are planned follow-ups (P1).
- **Not supported:** DingTalk approval workflows, custom group-robot webhooks, contacts/org sync, calendar/todo, and outbound messages to arbitrary users. A bot can hold several DingTalk apps; an app key can only belong to one bot.

## Security & privacy

- AppKey/AppSecret live only on the local host's encrypted credential store (an owner-only file when a secret store is unavailable), the same mechanism as the Feishu/Lark connector. They are never logged, never sent to 0tan Cloud, and the AppSecret is write-only — the renderer never receives it.
- Connection state, status history and API errors keep only non-secret metadata: appKey (masked in diagnostics), robotCode, bot name, Stream state history, and API error status/code/path. No access token, no AppSecret and no message body is recorded.
- DingTalk is contacted over its public endpoints only (`https://api.dingtalk.com` for access tokens, the Stream gateway, and active robot sends). No custom API target is derived from message text.
- Removing an app or the bot clears its credentials, state, links and Who-can-ask members. Messages still exist in DingTalk's own history; 0tan does not delete them.
