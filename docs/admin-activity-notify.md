# 管理后台新动态 QQ 私聊提醒

更新时间：2026-12-19

管理员后台出现新的待审核 / 待处理事项时，临东通通过 HTTP relay 把动态交给 QQ 机器人，由机器人私聊发给给机器人发过消息的好友（个人认证机器人下通常是核心管理员）。发送链路与发布运维提醒一样，是旁路能力：未配置、relay 不可达、超时或非 2xx 都只记录日志，不阻断业务请求，也不改变业务写入结果。

## 1. 触发范围

只推送“新进入待审核 / 待处理队列”的事件；审核通过、驳回、发布、编辑、管理员处置和普通业务流水不推送，避免把管理员私聊变成高频消息流。

| category   | 触发事件                                                                                                                 | 标题示例                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `user`     | `UserRegistrationSubmitted`、`UserAvatarChangeSubmitted`                                                                 | 新用户注册待审核、用户重新提交注册资料、新用户服务器验证注册、用户头像待审核                             |
| `provider` | `ProviderSubmitted`、`ProviderProfileChangeSubmitted`、`ProviderApiKeyChangeSubmitted`、`ProviderWebhookChangeSubmitted` | 新发卡方入驻申请、发卡方资料变更待审核、发卡方 API 密钥创建申请待审核、发卡方 Webhook 新增端点申请待审核 |
| `template` | `PassTemplateCreated`、`PassTemplateUpdateSubmitted`                                                                     | 新卡面模板待审核、卡面模板新版待审核                                                                     |
| `ticket`   | `PassTicketUpdateSubmitted`                                                                                              | 票券字段变更申请待审核                                                                                   |
| `dispute`  | `DisputeStatusChanged` 且 `toStatus = Submitted`                                                                         | 新争议提交                                                                                               |
| `storage`  | `StorageAlertRaised`                                                                                                     | 服务器存储空间告警                                                                                       |

`ProviderSubmitted` 如果 `source = admin_created` 会跳过，因为那是管理员自己创建的发卡方，不需要再提醒自己。`DisputeStatusChanged` 只有新建争议（`toStatus = Submitted`）才推送，管理员推进状态不会推送。

## 2. 配置

临东通部署根目录 `.env`：

```dotenv
# 管理后台新动态 relay 地址。远程部署时填写可访问的 HTTPS relay 地址。
YCT_QQ_BOT_ADMIN_ACTIVITY_URL="https://<雨城通提供的管理后台动态 relay 地址>"
YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN="<relay 使用的 Bearer token>"
# 可选：token 不写 .env 时从文件读取；TOKEN 为空才读取该文件。
YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN_FILE=""
YCT_QQ_BOT_ADMIN_ACTIVITY_TIMEOUT_MS=7000
# 设为 false 可全局关闭，不删除 URL/token 也能临时停用。
YCT_QQ_BOT_ADMIN_ACTIVITY_ENABLED=true
# 可选：本地待发送队列目录，建议填写部署目录之外的可写绝对路径。
LDPASS_ADMIN_ACTIVITY_STATE_DIR=""
# 可选：队列补发间隔秒数，默认 30，范围 5-3600。
LDPASS_ADMIN_ACTIVITY_FLUSH_INTERVAL_SECONDS=30
```

`YCT_QQ_BOT_ADMIN_ACTIVITY_URL` 必须是能够接收机器人 `/admin-activity` 请求体的地址：

- 如果临东通与 QQ 机器人同机部署，可以直接使用机器人事件桥地址，例如 `http://127.0.0.1:8765/admin-activity`；
- 如果临东通是独立服务器，需要填写雨城通提供的 HTTPS relay 地址，由 relay 把请求转发到机器人事件桥的 `/admin-activity`，并使用雨城通机器人配置的 `QQ_BOT_ADMIN_ACTIVITY_TOKEN`（或 relay 与机器人之间约定的 token）。
- 现有部署运维提醒的 `YCT_OPS_NOTIFY_URL` 契约只接受运维阶段事件，不能直接接收本功能的事件；本功能使用独立配置，避免和运维提醒互相影响。

Token 只通过 `Authorization: Bearer <token>` 发送，不写入 URL、日志或业务表。未配置 URL 或 token 时只记录一条 info 日志并跳过；本地开发和 CI 不受影响。

### 机器人端准备

在机器人服务器的环境文件中配置以下变量，再重启机器人。

```dotenv
QQ_BOT_EVENT_PORT=8765
QQ_BOT_EVENT_BIND=127.0.0.1
QQ_BOT_ADMIN_ACTIVITY_TOKEN="至少 16 位随机串"
QQ_BOT_ADMIN_ACTIVITY_STATE_PATH=state/admin-activity.json
QQ_BOT_OPS_RECIPIENT_PATH=state/ops-recipients.json
QQ_BOT_OPS_STATE_PATH=state/ops-reminders.json
```

直连事件桥时，临东通的 `YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN` 与机器人端 `QQ_BOT_ADMIN_ACTIVITY_TOKEN` 填写同一值。跨机 HTTPS relay 根据外层鉴权配置接收请求，并携带机器人端 token 转发到 `/admin-activity`。relay 需要支持本页列出的六个类别及 `provider` 来源类型。

管理员先加机器人好友并私聊发送 `/运维`，确保机器人接收人列表已有记录。接收人沿用部署运维提醒的好友列表。

### 部署目录和升级保留

当前独立包启动入口读取部署根目录的 `.env`，随后 Next.js 服务把运行时工作目录切换到 `apps/web`。通知队列和 token 文件使用相对路径时，按这个运行时工作目录解析。

生产部署可给 `LDPASS_ADMIN_ACTIVITY_STATE_DIR` 和 `YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN_FILE` 填写绝对路径，便于在更换部署目录时保留配置与队列。例如 Windows 使用 `D:/wwwroot/ldpass/shared/admin-activity`，Linux 使用 `/www/ldpass/shared/admin-activity`。运行账号需要具备队列目录读写权限和 token 文件读取权限。

更新机器人时保留 `state/admin-activity.json`、`state/ops-recipients.json`、`state/ops-reminders.json`。临东通通知配置修改后重启临东通进程。

### 上线验证

1. 在机器人服务器请求 `http://127.0.0.1:8765/health`，确认响应中 `adminActivity` 为 `true`。
2. 确认临东通服务器能够访问所填 relay，并且 relay 能访问机器人事件桥。
3. 在临东通提交一条待审核事项，例如普通用户注册申请，检查管理员是否收到私聊。
4. 在临东通日志中查找 `[admin-activity]`，检查发送结果。401/403 对照两端 token 与 relay 鉴权配置，400 对照 relay 与机器人的类别支持，5xx 或超时检查链路与机器人状态。
5. QQ 拒绝主动私聊时，检查机器人返回的 pending 和权限提示，并私聊发送 `/运维` 补发。

## 3. 请求契约

请求体和雨城通 QQ 机器人 `POST /admin-activity` 的契约一致：

```http
POST $YCT_QQ_BOT_ADMIN_ACTIVITY_URL
Authorization: Bearer $YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN
Content-Type: application/json
```

```json
{
  "eventId": "7c8b6b1e-4d07-4a77-9f04-2c1e4b3f0a11",
  "category": "user",
  "title": "新用户注册待审核",
  "detail": "example_user · example@example.com",
  "actorType": "user",
  "occurredAt": "2026-12-19T13:50:00.000Z"
}
```

| 字段         | 必填 | 说明                                                                                   |
| ------------ | ---- | -------------------------------------------------------------------------------------- |
| `eventId`    | 是   | 领域事件 ID，重复推送同一 ID 时机器人只发一次                                          |
| `category`   | 是   | `user` / `provider` / `template` / `ticket` / `dispute` / `storage`                    |
| `title`      | 是   | 最多 120 字，超出截断                                                                  |
| `detail`     | 否   | 最多 200 字，超出截断；只包含用户名、发卡方名、模板名、卡号尾号/ID、原因摘要等展示信息 |
| `actorType`  | 否   | `user` / `provider` / `admin` / `system`                                               |
| `occurredAt` | 否   | 事件发生时间 ISO 字符串                                                                |

机器人端会按 `eventId` 幂等；如果私聊主动消息被 QQ 拒绝，机器人会把内容放入运维提醒的 pending，好友私聊机器人发送 `/运维` 可补发。

## 4. 失败行为

- 领域事件监听器只负责异步入队并尝试发送，不等待 relay/QQ 响应，不影响注册、发卡方申请、模板提交、争议提交等业务请求。
- 未配置时跳过；HTTP 非 2xx、超时、网络错误只打印不含 token 的 warning。
- 发送前会先把动态写入本地待发送队列（`LDPASS_ADMIN_ACTIVITY_STATE_DIR`，默认 `<进程工作目录>/.ldpass-admin-activity/pending-notifications.json`），按 `eventId` 去重；成功或 relay 明确判定请求非法（非 401/403/408/429 的 4xx）时移出队列；网络错误、超时、401/403/408/429、5xx 会保留并在后台定时补发。
- 队列文件不可写时会退化为直接尝试发送一次，不会阻断业务；队列最多保留 200 条。
- 机器人端自身有按 `eventId` 的幂等状态；同一事件重复投递不会重复私聊。

## 5. 测试

```powershell
pnpm test:admin-activity
```

测试使用本地随机端口的 mock relay，覆盖用户注册、发卡方入驻/资料/API 密钥/Webhook、卡面模板、票券字段、争议、头像、存储告警等事件，以及审核动作不推送、关闭开关不推送、请求路径和 Bearer token 校验、relay 暂时失败后队列保留并补发成功。

## 6. 安全边界

- 只发送类别、标题、简短说明、来源类型和时间；不发送密码、PIN、Token、密钥、会话、完整 openid 等敏感信息。
- relay 地址应为 HTTPS；只有本地回环 mock 才使用 HTTP。
- 日志不打印 token；请求使用 `redirect: "error"`，避免 Authorization 被重定向到其他主机。
- 接收人由 QQ 机器人维护（给机器人发过消息或添加机器人好友的管理员），临东通不保存 openid，也不能指定任意 QQ 用户。
