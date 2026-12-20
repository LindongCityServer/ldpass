# 临东通发布运维提醒（雨城通 QQ 机器人）

临东通在发布/更新的关键阶段，通过雨城通提供的 HTTPS relay 向开启了「运维提醒」的 QQ 群发送通知。

边界：

- 临东通**不直接连接 QQ 机器人**，也不拼装 QQ 消息文案；消息由雨城通机器人根据请求字段生成。
- 管理后台新动态提醒使用另一套配置和机器人接口，详见 [管理后台新动态 QQ 私聊提醒](./admin-activity-notify.md)。
- 通知是**旁路能力**：未配置、relay 不可达、超时、返回 `duplicate` 或 `sent:0` 都只记录日志，不阻断发布，也不改变发布脚本退出码。
- relay 地址和 token 由雨城通运维提供，必须通过环境变量或密钥文件注入，不要猜测正式地址，也不要把 token 提交到仓库。

## 1. 阶段

| phase         | 触发时机                               | 主要字段                                  |
| ------------- | -------------------------------------- | ----------------------------------------- |
| `start`       | 停止服务或重启之前                     | `summary`、`expectedMinutes`、`startedAt` |
| `end`         | 新版本启动、健康检查通过、发布流程成功 | `updateId`、`version`                     |
| `failed`      | 发布失败                               | `reason`                                  |
| `rolled_back` | 已回滚且旧版本恢复并通过健康检查       | `version`（回滚后的版本）、`reason`       |
| `cancelled`   | 计划取消                               | `updateId`、`version`                     |

同一次更新的 `start` 和后续阶段必须复用同一个 `updateId`。`updateId` 由 notifier 在 `start` 时生成：

```text
ldpass-<UTC时间>-<8位随机短串>
例如 ldpass-20261123T210000Z-a1b2c3d4
```

规则：1-80 位，只允许字母、数字和 `. _ : -`。

## 2. 配置

在部署根目录的 `.env` 中配置（不要提交真实值）：

```env
# 由雨城通运维提供；未提供时留空，本地开发和 CI 会跳过通知。
YCT_OPS_NOTIFY_URL="https://<雨城通运维提供的地址>"
YCT_OPS_NOTIFY_TOKEN="<雨城通运维提供的 token>"
# 可选：token 不写 .env 时从文件读取；YCT_OPS_NOTIFY_TOKEN 为空才读取该文件。
YCT_OPS_NOTIFY_TOKEN_FILE=""

# 请求超时，默认 7000ms；生产建议 5000-10000。
YCT_OPS_NOTIFY_TIMEOUT_MS=7000
# 设为 false 可全局关闭运维提醒。
YCT_OPS_NOTIFY_ENABLED=true

# 可选：updateId 状态目录，默认 <部署根目录>/.ldpass-ops。
LDPASS_OPS_STATE_DIR=""
# 可选：覆盖版本号；默认自动读取 package.json / DEPLOYMENT-MANIFEST.json。
LDPASS_OPS_VERSION=""

# 仅 deploy-start.mjs 使用：启动通知文案、预计分钟数、健康检查等待时间。
LDPASS_OPS_NOTIFY_SUMMARY=""
LDPASS_OPS_EXPECTED_MINUTES=3
LDPASS_OPS_HEALTH_TIMEOUT_SECONDS=120
```

说明：

- `YCT_OPS_NOTIFY_URL` 或 token 任一为空时，notifier 只记录一条 info 日志并跳过，不报错。
- `YCT_OPS_NOTIFY_TOKEN` 优先；为空时才读取 `YCT_OPS_NOTIFY_TOKEN_FILE`。token 文件内容建议只放一行 token。
- `LDPASS_OPS_STATE_DIR` 相对路径按部署根目录解析。状态文件默认是 `<部署根目录>/.ldpass-ops/current-update.json`，只保存 `updateId`、版本、阶段结果等非敏感字段，不保存 URL/token。
- 生产环境建议使用 `https://`。notifier 允许 `http://` 只是为了本地 mock 联调；非 HTTPS 会打一条 warning。

## 3. 请求契约

```http
POST $YCT_OPS_NOTIFY_URL
Authorization: Bearer $YCT_OPS_NOTIFY_TOKEN
Content-Type: application/json
```

请求体字段：

| 字段              | 必填 | 说明                                                     |
| ----------------- | ---- | -------------------------------------------------------- |
| `system`          | 是   | 固定 `ldpass`                                            |
| `phase`           | 是   | `start` / `end` / `failed` / `rolled_back` / `cancelled` |
| `updateId`        | 是   | 1-80 位，只允许字母、数字和 `. _ : -`                    |
| `version`         | 是   | 临东通版本号、构建号或发布 tag，自动取自现有版本来源     |
| `summary`         | 否   | 本次更新一句话，最多 120 字，仅 `start`                  |
| `expectedMinutes` | 否   | 预计分钟数，1-180，仅 `start`                            |
| `startedAt`       | 否   | ISO 8601 开始时间，仅 `start`                            |
| `reason`          | 否   | 失败/回滚原因，最多 120 字，仅 `failed` / `rolled_back`  |

`start` 示例：

```json
{
  "system": "ldpass",
  "phase": "start",
  "updateId": "ldpass-20261123T210000Z-a1b2c3d4",
  "version": "2026.11.23",
  "summary": "账号与乘车码服务更新",
  "expectedMinutes": 15,
  "startedAt": "2026-11-23T21:00:00+08:00"
}
```

`end` 示例：

```json
{
  "system": "ldpass",
  "phase": "end",
  "updateId": "ldpass-20261123T210000Z-a1b2c3d4",
  "version": "2026.11.23"
}
```

`failed` / `rolled_back` 示例：

```json
{
  "system": "ldpass",
  "phase": "failed",
  "updateId": "ldpass-20261123T210000Z-a1b2c3d4",
  "version": "2026.11.23",
  "reason": "健康检查未通过，正在排查"
}
```

服务端按 `updateId + phase` 幂等：重复请求返回 `duplicate`；没有群开启「运维提醒」时返回 `sent:0`。这两种都不代表发布失败。

## 4. 手动命令

在**仓库根目录**执行（独立包部署则在包根目录把 `scripts/ops-notify.mjs` 换成 `ops-notify.mjs`）：

```powershell
# 手动发 start：生成并保存 updateId，后续阶段自动复用
node scripts/ops-notify.mjs start --env-file .env --summary "账号与乘车码服务更新" --expected-minutes 15

# 查看当前 updateId 和每个阶段的结果
node scripts/ops-notify.mjs status --env-file .env

# 新版本健康检查通过后发 end
node scripts/ops-notify.mjs end --env-file .env

# 发布失败
node scripts/ops-notify.mjs failed --env-file .env --reason "健康检查未通过，正在排查"

# 回滚完成，version 填回滚后的版本
node scripts/ops-notify.mjs rolled_back --env-file .env --version 2026.11.22 --reason "已回滚到上一版本"

# 计划取消
node scripts/ops-notify.mjs cancelled --env-file .env

# dry-run：只打印将发送的 JSON，不发请求
node scripts/ops-notify.mjs start --env-file .env --dry-run --summary "演练" --expected-minutes 5
```

如果不想用 `--env-file`，也可以先在当前 shell 设置环境变量：

```powershell
$env:YCT_OPS_NOTIFY_URL = "https://<雨城通运维提供的地址>"
$env:YCT_OPS_NOTIFY_TOKEN = "<雨城通运维提供的 token>"
node scripts/ops-notify.mjs start --summary "手动更新" --expected-minutes 10
```

常用参数：

- `--update-id ID`：手动指定/关联 updateId。状态文件丢失时，用它让 `end`/`failed`/`rolled_back` 与 `start` 对齐。
- `--force`：忽略本地“已发送”去重，强制再发一次；服务端仍会按 `updateId + phase` 幂等。
- `--json`：输出机器可读结果；`--strict`：通知失败时返回非 0（默认始终返回 0）。
- `--timeout-ms N`：覆盖本次超时。
- `--quiet` / `--verbose`：减少或增加日志。

`status` 只读取本地状态文件，不会发请求。

## 5. 发布流程接入

### 5.1 Windows + 宝塔：`scripts/deploy-windows-bt.ps1`

脚本会提前把部署根目录 `.env` 中的运维提醒相关键注入当前进程（已有同名环境变量优先），然后：

1. 下载、构建、`db:push` 完成后，在**停止 PM2 之前**发送 `start`；
2. 新版本启动，`http://127.0.0.1:<AppPort>/api/health`、本机路由/静态资源、Nginx、公网检查全部通过后发送 `end`；
3. PM2 切换、健康检查、路由检查或后续步骤失败时发送 `failed`；
4. 回滚旧 release，并等旧版本健康检查通过后发送 `rolled_back`（`version` 是旧版本）；
5. `-CancelPlan` 发送 `cancelled`；手动中断（Ctrl+C）也会尽力发送 `cancelled`。

参数：

```powershell
# 预计更新时间写进 start 通知
powershell.exe -ExecutionPolicy Bypass -File .\scripts\deploy-windows-bt.ps1 -ExpectedMinutes 25

# 临时关闭运维提醒（不影响发布）
powershell.exe -ExecutionPolicy Bypass -File .\scripts\deploy-windows-bt.ps1 -SkipOpsNotify

# 取消已登记但未完成的更新通知，然后退出；不会回滚正在运行的版本
powershell.exe -ExecutionPolicy Bypass -File .\scripts\deploy-windows-bt.ps1 -CancelPlan -CancelReason "窗口期取消"
```

注意：

- 下载源码、安装依赖、构建、`db:push` 等**服务未受影响的前置失败**发生在 `start` 之前，不会发送 `failed`；这是为了避免把纯构建失败误报成线上更新失败。
- `-CancelPlan` 只负责发 `cancelled` 并退出，不会执行部署或回滚；它和部署共用本地互斥锁。
- 通知失败只会打印 warning，不会改变脚本退出码。

### 5.2 Node v24 独立包：`deploy-start.mjs`

独立包启动时：

1. 读取 `.env` 后立即发起 `start`（与 SQLite 准备、`prisma db push` 并行），随后启动 Next.js（文案 `LDPASS_OPS_NOTIFY_SUMMARY`，默认「临东通服务启动」）；
2. 后台轮询 `http://127.0.0.1:3200/api/health`，返回 `{"ok":true}` 后发送 `end`；
3. 密钥配置不安全、`prisma db push` 失败、Next.js 启动失败时发送 `failed`；
4. 健康检查超过 `LDPASS_OPS_HEALTH_TIMEOUT_SECONDS`（默认 120 秒）仍未通过时发送 `failed`，但不会杀死已在运行的服务。

`deploy-start.mjs` 的启动通知与数据库同步并行，不额外阻塞 Next.js 启动；`end`/`failed` 会等 `start` 请求结束后再发，保证顺序。

直接执行 `start.mjs` 不会发送通知；只有 `deploy-start.mjs` 是带通知的部署入口。

### 5.3 健康检查

现有健康检查接口是 `GET /api/health`，由 `HealthController` 返回：

```json
{ "ok": true, "service": "ldpass-next-api" }
```

- 本机地址：`http://127.0.0.1:3200/api/health`
- 独立包固定监听 `0.0.0.0:3200`；宝塔部署的端口由 `-AppPort` 控制（默认 3200）。

不需要新增业务健康检查接口。

## 6. 失败、超时与幂等

- 单次请求默认超时 7000ms，范围 5000-10000ms；**不自动重试**，避免阻塞发布。
- 通知调用是同步旁路：relay 不可达时每个阶段最多等待一次超时（默认 7 秒），然后继续发布；不会无限重试。
- 本地状态已记录 `sent` / `duplicate` 的阶段会直接跳过；重复执行 `end` 不会重复请求。
- 服务端返回 `duplicate` 时只记录结果，不重试；返回 `sent:0` 视为成功（没有群开启提醒）。
- relay 不可达/超时/HTTP 非 2xx：记录脱敏 warning（只打印 `origin`，不打印路径/查询串/响应体），发布继续。
- notifier 默认退出码为 0；`--strict` 仅用于人工排查，不建议接进发布脚本。
- `deploy-start.mjs` 的 `prisma db push` 失败仍按原有非 0 退出码退出；通知失败不会覆盖该退出码。

## 7. 安全

- token 只从 `YCT_OPS_NOTIFY_TOKEN` 或 `YCT_OPS_NOTIFY_TOKEN_FILE` 读取，不写入状态文件、日志、构建产物或命令行参数。
- 日志里的 URL 只保留 `scheme://host[:port]`；路径、查询串和服务端响应体不落日志。
- HTTP 重定向被禁用（`redirect: "error"`），避免 Authorization 被带到其他主机。
- 生产必须使用雨城通提供的 HTTPS relay；本地 mock 才使用回环 HTTP。
- `.env` 已被 `.gitignore` 忽略；`.env.example` 只保留空值。token 文件应限制为运行账号可读。
- 生产 `.env` 本身含 token；宝塔发布脚本会把它复制到服务器上的 release/backup 目录（既有部署行为）。这些目录必须限制访问权限，不要打包外传。
- 请求体只包含发布字段，不包含用户数据、数据库内容或业务日志。

## 8. 测试

```powershell
pnpm test:ops-notify
```

或直接：

```powershell
node scripts/ops-notify.test.mjs
```

测试使用本地随机端口的 mock HTTP 服务（不访问公网、不写死端口），覆盖：

- dry-run JSON 合法且不发请求；
- `start`/`end` 复用同一 updateId；
- 重复 `end` 本地跳过；服务端 `duplicate` 不重试；
- 失败后能发 `failed` / `rolled_back`，`rolled_back` 使用回滚后版本；
- 端点不可达、超时时仍返回 BestEffort，CLI 退出码为 0；
- 日志和状态文件搜不到 token、URL 查询串或响应体 secret；
- token 文件读取、未配置跳过、`cancelled`、updateId 格式与版本来源。

## 9. 联调与上线检查

1. 由雨城通运维提供 relay URL 和 Bearer token；填入服务器部署根目录 `.env`，不要提交。
2. 确认 `YCT_OPS_NOTIFY_TIMEOUT_MS` 在 5000-10000 之间，`YCT_OPS_NOTIFY_ENABLED=true`。
3. 先 dry-run，确认 JSON 字段和版本号正确且包含 token 的日志为空。
4. 手动 `start`，在测试群确认收到「开始更新」；`status` 查看 updateId。
5. 手动 `end`，确认收到完成消息；再执行一次 `end`，确认本地跳过或服务端返回 `duplicate`。
6. 用一个测试 updateId 手动发 `failed` 和 `rolled_back`，确认文案字段符合预期。
7. 演练 relay 不可达/超时：确认发布脚本退出码不变、日志只有脱敏 warning。
8. 检查日志和构建产物中不包含 token；正式 URL/token 未下发前保持空值，本地/CI 会跳过。

## 10. 已知限制

- **待联调填 URL/token**：当前仓库不包含正式 relay 地址或 token；在雨城通运维提供前，所有通知都会跳过。
- 没有离线队列和自动重试；relay 短暂不可用时该阶段通知会丢失，需要人工补发。
- 本地去重状态按部署根目录/主机保存；多主机部署时依赖雨城通服务端按 `updateId + phase` 幂等。
- 如果 `.ldpass-ops` 目录不可写，宝塔发布脚本可能发出 `start` 但后续阶段无法自动复用 `updateId`；请确保该目录可写，必要时手动用 `--update-id` 补发。独立包 `deploy-start.mjs` 已在进程内保留 updateId 兜底。
- 独立包进程守护在崩溃后反复重启时，每次 `deploy-start.mjs` 都会生成新的 `start`；如遇崩溃循环，先设置 `YCT_OPS_NOTIFY_ENABLED=false`，修复后再恢复。
- `-CancelPlan` 是通知层的取消，不会撤销已经完成的部署或回滚；Ctrl+C 触发的 `cancelled` 是尽力而为。
- 独立包健康检查超时只发 `failed`，不会主动停止服务；进程守护仍按原有策略处理。
- 发布前置阶段（下载、构建、`db:push`）失败时，因为还没发 `start`，不会自动发 `failed`。
