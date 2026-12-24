# Windows Server + 宝塔面板部署草案

## 使用 0.4.0 独立部署包

使用 Windows x64 和 Node.js 24.x。先按包根 `README.md` 的升级清单停服、备份和核对 `.env`，将宝塔守护的工作目录切到新包根，启动 `deploy-start.cmd`（默认 `C:\node-v24\node.exe`，可用 `LDPASS_NODE24` 指定）。不要同时守护旧进程，也不要跳过首次数据库同步；本版会补齐访问密钥、定向领取、QQ 快速绑定和管理员 Token 相关结构。确认 `http://127.0.0.1:3200/api/health` 返回 `ok: true` 后再切入流量。

网关、机器人和通知均按需启用，详见包内 `docs/access-passes.md`、`docs/qq-bot-quick-link.md`、`docs/ops-notify.md` 和 `docs/admin-activity-notify.md`。数据库、通知队列及各自父目录应允许守护进程账号读写。回滚见包根 `MIGRATION.md`。

**下文的 pnpm、构建和脚本命令仅适用于源码部署，独立包无需执行。**

## 1. 服务器组件

- Node.js：建议使用当前 Active LTS 或 Maintenance LTS。
- npm：随 Node.js 安装即可。
- pnpm：不要求全局安装；第一阶段通过 `npx --yes pnpm@10.14.0 ...` 临时运行仓库固定版本。
- SQLite：默认使用仓库根目录 `data\ldpass.sqlite`，不需要单独安装数据库服务。
- Nginx：使用宝塔面板自带或面板管理的 Nginx 反代。
- 进程守护：只需要守护 Next.js Web 进程。宝塔进程守护、NSSM、系统服务或平台自带 Next.js 托管均可，PM2 不是硬性要求。

## 2. 目录建议

```text
D:\wwwroot\ldpass\
  current\          # 当前发布版本
  releases\         # 历史发布包
  logs\             # 应用日志
  backups\          # 数据库备份或导出文件
```

发布时尽量采用新目录构建完成后切换 `current` 的方式，减少半更新状态。

## 3. 环境变量

从 `.env.example` 复制一份生产环境配置，重点检查：

- `DATABASE_URL`：SQLite 文件地址，默认 `file:./data/ldpass.sqlite`。
- `AUTH_COOKIE_DOMAIN`：同二级域名共享登录态时使用，例如 `.example.com`。
- `SESSION_SECRET`：长随机字符串。
- `PROVIDER_API_KEY_SECRET`：发卡方开放 API 密钥哈希使用的长随机字符串。
- `WEBHOOK_SECRET_ENCRYPTION_KEY`：加密保存发卡方 Webhook 签名密钥的长随机字符串。未单独设置时会回退使用 `PROVIDER_API_KEY_SECRET` 或 `SESSION_SECRET`，但生产环境建议单独设置。
- `WEBHOOK_DISPATCH_ENABLED`：是否启用 Webhook 异步投递，默认启用；设置为 `false` 可临时停止外部回调。
- `WEBHOOK_DISPATCH_INTERVAL_SECONDS`：Webhook 扫描间隔，默认 30 秒。
- `WEBHOOK_DELIVERY_TIMEOUT_SECONDS`：单次 Webhook HTTP 投递超时，默认 8 秒。
- `WEBHOOK_MAX_ATTEMPTS`：单条 Webhook 投递最多尝试次数，默认 5 次。
- `ACTION_LINK_EXPIRY_SWEEP_ENABLED`：是否启用操作链接过期清理，默认启用；设置为 `false` 可临时关闭后台清理。
- `ACTION_LINK_EXPIRY_SWEEP_INTERVAL_SECONDS`：操作链接过期清理扫描间隔，默认 60 秒。
- `ACTION_LINK_EXPIRY_SWEEP_BATCH_SIZE`：单次最多清理的过期操作链接数量，默认 100。
- `PASSWORD_PEPPER`：密码哈希额外 pepper，必须和数据库分开备份。
- `PIN_PEPPER`：PIN 哈希额外 pepper，必须和数据库分开备份。
- `PASSWORD_PEPPER_LEGACY` / `PIN_PEPPER_LEGACY`：更换 pepper 时填入旧值，用户下次成功登录或校验 PIN 后会自动迁移到新 pepper；全部迁移完成后再删除。
- `WEBHOOK_SECRET_ENCRYPTION_KEY_LEGACY` / `PROVIDER_API_KEY_SECRET_LEGACY`：更换加密密钥时填入旧值，旧密文仍可解密。
- `AUTH_LOGIN_*` / `AUTH_PIN_*`：登录与 PIN 失败限流阈值，默认账号 5 次失败锁定 15 分钟。
- `TRUST_PROXY_HEADERS`：反向代理部署保持 `true`；直接暴露公网时设为 `false`，避免伪造来源 IP。
- `BDSLM_BASE_URL`：当前 BDSLM 服务地址。
- `BDSLM_POLL_INTERVAL_MS`：聊天轮询间隔，第一阶段默认 1000。
- `BDSLM_REQUEST_TIMEOUT_MS`：单次 BDSLM HTTP 请求超时时间，默认 5000。
- `STORAGE_ALERT_MIN_FREE_BYTES` / `STORAGE_ALERT_MIN_FREE_RATIO`：低存储提醒阈值。
- `YCT_OPS_NOTIFY_URL` / `YCT_OPS_NOTIFY_TOKEN` / `YCT_OPS_NOTIFY_TOKEN_FILE`：雨城通 QQ 机器人发布运维提醒 relay；由雨城通运维提供，未配置时跳过通知。详见 `docs/ops-notify.md`。
- `YCT_OPS_NOTIFY_TIMEOUT_MS` / `YCT_OPS_NOTIFY_ENABLED`：运维提醒超时（默认 7000ms）和总开关。
- `LDPASS_OPS_STATE_DIR`：可选，updateId 状态目录，默认 `.ldpass-ops`。

生产环境的密钥不要提交到 Git。初始超级管理员密码建议只在执行 seed 命令时临时设置，不要长期保存在 `.env` 中。

## 4. 数据库前置检查

`db:generate` 只生成 Prisma Client，不需要连接数据库；`build` 也可以在数据库未启动时完成。因此看到 build 成功不代表数据库已经可用。

当前默认使用 SQLite，不需要启动 PostgreSQL/MySQL 这类数据库服务。执行数据库同步前必须确认：

1. 仓库根目录已经有 `.env`，不能只依赖 `.env.example`。
2. `DATABASE_URL` 使用 SQLite `file:` 地址，默认可以保留 `file:./data/ldpass.sqlite`。
3. 应用目录有写入权限，能创建 `data` 目录和 `ldpass.sqlite` 文件。
4. 备份策略已经覆盖 `data\ldpass.sqlite`，以及可能出现的 `ldpass.sqlite-wal`、`ldpass.sqlite-shm` 文件。

可以先创建数据目录：

```powershell
New-Item -ItemType Directory -Force .\data
```

`.env` 中数据库配置示例：

```env
DATABASE_URL="file:./data/ldpass.sqlite"
SESSION_SECRET="请替换为至少 32 字符的随机字符串"
PROVIDER_API_KEY_SECRET="请替换为另一段至少 32 字符的随机字符串"
OPEN_API_RATE_LIMIT_WINDOW_SECONDS=60
OPEN_API_RATE_LIMIT_MAX_REQUESTS=120
WEBHOOK_SECRET_ENCRYPTION_KEY="请替换为另一段至少 32 字符的随机字符串"
WEBHOOK_DISPATCH_ENABLED=true
WEBHOOK_DISPATCH_INTERVAL_SECONDS=30
WEBHOOK_DELIVERY_TIMEOUT_SECONDS=8
WEBHOOK_MAX_ATTEMPTS=5
ACTION_LINK_EXPIRY_SWEEP_ENABLED=true
ACTION_LINK_EXPIRY_SWEEP_INTERVAL_SECONDS=60
ACTION_LINK_EXPIRY_SWEEP_BATCH_SIZE=100
```

## 5. 构建流程

### 5.1 推荐脚本部署

仓库提供了 Windows + 宝塔环境的部署脚本：

```text
scripts\deploy-windows-bt.ps1
```

推荐服务器目录仍保持：

```text
D:\wwwroot\ldpass\
  .env
  data\
  scripts\deploy-windows-bt.ps1
  releases\
  backups\
```

执行示例：

```powershell
Set-Location D:\wwwroot\ldpass\scripts
powershell.exe -ExecutionPolicy Bypass -File .\deploy-windows-bt.ps1
```

脚本默认做这些事：

1. 从 GitHub 下载指定仓库和分支的源码压缩包。
2. 在 `releases\<时间>-<ref>-<commit>` 新目录中安装依赖并构建。
3. 校验 `.next\BUILD_ID`、`.next\static` 和 App Router manifest 是否存在。
4. 备份 `.env` 与 `data`。
5. 执行 `db:push`，除非传入 `-SkipDbPush`。
6. 切换 PM2 进程到新 release。
7. 用本机地址检查 `/api/health`、几个公开页面，以及这些页面引用的 `/_next/static/*` 是否能返回 200。烟雾路由包含 `/admin`、`/lindong-client`、`/login`、`/register`、`/verify-account`、provider 和 account 页面。敏感 HTML 出现 `X-Cache` 或 `X-Nextjs-Cache` 命中，或 `Cache-Control` 含 `max-age>0` 时检查失败。provider/login 等静态登录源站的 `X-Nextjs-Cache: HIT` 不作为默认失败路由。
8. 重载 Nginx，除非传入 `-SkipNginxReload`。
9. 做公网烟雾检查。

默认不要让 Nginx 单独接管 `/_next/static/*`。脚本会停用它曾经生成过的：

```text
C:\BtSoft\nginx\conf\proxy\<域名>\000-next-static.conf
```

这样可以让页面 HTML 和静态资源都由同一个 Next.js 进程处理，避免“HTML 是新版，但静态目录是旧版或半复制状态”的 404。只有在明确需要保留旧 chunk 缓存时，才传入：

```powershell
-EnableSharedNextStatic
```

### 5.5 代理缓存取证与 Nginx 私有路由 include

曾观测到生产普通 `/admin` 返回 `X-Cache: HIT`、`X-Nextjs-Cache: HIT`、`Cache-Control: no-cache,max-age=43200`，HTML 引用了旧 CSS `eeaa14cf90b0e9db` 和旧 admin layout `8ae7b418da3799cc`、page `44dd7e2e41237cfd`，均为 404。带 `?ldpass_diagnostic=041` 的响应为 `MISS`，新 layout `82282f2684888df4`、page `0a681abf6e6780c4`、CSS `9b19882818540acb` 共 11 个资源均返回 200。这说明外层 Nginx 仍缓存旧 HTML。应用发送 `no-store` 不能阻止 Nginx 使用 `proxy_ignore_headers` 等规则继续缓存。

只读诊断命令会分别请求普通 `/admin` 和带 query 的页面，检查 `X-Cache`、`X-Nextjs-Cache`、`Cache-Control`，抓取两份 HTML 的全部 `/_next/static/*` 并比较资源集合，然后逐个用 GET 检查状态。它不会发送 purge、ban 或其他清缓存请求，发现故障返回非零退出码：

```powershell
node scripts\proxy-cache-diagnostic.mjs --base-url https://ldpass.shangxiaoguan.top --route /admin --diagnostic-query ldpass_diagnostic=041
```

独立脚本 `scripts\ensure-nginx-private-routes.ps1` 只生成或预览应放入目标 `server {}` 的 include 文件，不会猜测凭据、reload Nginx、purge 缓存或自动修改未知站点 root。它为 `/admin`、`/admin/`、login、`lindong-client`、account/provider API、register、verify 等动态路由写入 `proxy_cache off`、`proxy_no_cache 1`、`proxy_cache_bypass 1` 和 `no-store` 响应头。脚本读取指定的现有配置。发现目标路由已有 location 时会停止并报告冲突，默认拒绝覆盖已有输出文件，使用 `-Force` 才会重生成。默认先预览并人工确认 include 位置：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\ensure-nginx-private-routes.ps1 -Preview
powershell -ExecutionPolicy Bypass -File scripts\ensure-nginx-private-routes.ps1 -ExistingConfigPath C:\BtSoft\nginx\conf\vhost\ldpass.conf -OutputPath C:\BtSoft\nginx\conf\proxy\ldpass-private-routes.conf
# 确认 include 后执行 nginx -t，再按站点流程 reload
```

该配置适用于动态私有页面和 API。`/_next/static/` 应继续使用 Next 进程或明确的长期 immutable 静态缓存策略。它不能修复已经被错误缓存的对象，需等待 TTL、替换缓存键或由有权限的运维流程处理。

公网检查失败时要注意区分状态：

- 如果失败发生在 PM2 切换前，线上仍是旧版。
- 如果失败发生在 PM2 切换后，脚本会保留新 release，并提示“PM2 可能正在运行此 release”。此时应先看 `pm2 jlist` 或访问 `http://127.0.0.1:3200/api/health`，不要仅凭脚本退出码判断线上仍是旧版。

常用参数：

```powershell
# 指定分支或 commit
powershell.exe -ExecutionPolicy Bypass -File .\deploy-windows-bt.ps1 -Ref main

# 公网域名暂时未配好时允许本机部署成功
powershell.exe -ExecutionPolicy Bypass -File .\deploy-windows-bt.ps1 -AllowPublicCheckFailure

# 临时跳过公网检查，只验证本机 Next 和 PM2
powershell.exe -ExecutionPolicy Bypass -File .\deploy-windows-bt.ps1 -SkipPublicCheck

# 预计更新时间写进 start 通知，默认 20 分钟
powershell.exe -ExecutionPolicy Bypass -File .\deploy-windows-bt.ps1 -ExpectedMinutes 25

# 临时关闭运维提醒，不影响发布
powershell.exe -ExecutionPolicy Bypass -File .\deploy-windows-bt.ps1 -SkipOpsNotify
```

`-CancelPlan` 用于取消已登记但未完成的更新通知：

```powershell
powershell.exe -ExecutionPolicy Bypass -File .\deploy-windows-bt.ps1 -CancelPlan -CancelReason "窗口期取消"
```

它只发送 `cancelled` 并退出，不会执行部署或回滚；与正常部署共用本地互斥锁。

### 5.2 手工部署命令

```powershell
npx --yes pnpm@10.14.0 install --frozen-lockfile
npx --yes pnpm@10.14.0 db:generate
npx --yes pnpm@10.14.0 build
npx --yes pnpm@10.14.0 db:push

$env:SEED_ADMIN_USERNAME="admin"
$env:SEED_ADMIN_EMAIL="admin@example.com"
$env:SEED_ADMIN_PASSWORD="请替换为至少 12 位的管理员密码"
$env:SEED_ADMIN_PIN="请替换为 4 到 12 位数字 PIN"
npx --yes pnpm@10.14.0 seed:super-admin
Remove-Item Env:\SEED_ADMIN_PASSWORD
Remove-Item Env:\SEED_ADMIN_PIN
```

当前仓库还没有提交正式 Prisma migrations 目录，所以第一阶段本地和单机部署先使用 `db:push` 把 schema 同步到数据库。后续生成并提交初始 migration 后，生产部署再切换为 `db:deploy`。

拉取包含 `packages/database/prisma/schema.prisma` 变更的提交后，也需要重新执行 `db:push`，例如登录设备最后登录 IP、IP 属地和登录时间字段这类结构更新。

首次部署没有锁文件时，先在开发机生成并提交 `pnpm-lock.yaml`；服务器上使用 `--frozen-lockfile`。

仓库根 `pnpm-workspace.yaml` 已显式允许 Prisma、esbuild 和 sharp 的构建脚本。如果 pnpm 版本升级后仍提示 build scripts 审批，需要检查 `onlyBuiltDependencies` 是否被保留。

如果服务器后续选择全局安装 pnpm 或启用 Corepack，也必须保持版本和仓库 `packageManager` 一致，不要混用多个包管理器生成锁文件。

### 5.3 发布运维提醒（雨城通 QQ 机器人）

发布脚本会提前把部署根目录 `.env` 中的运维提醒相关键注入当前进程（已有同名环境变量优先），并在以下时机调用 `scripts/ops-notify.mjs`：

- 停止 PM2 之前发 `start`；
- 新版本 `/api/health`、本机路由/静态资源、Nginx、公网检查全部通过后发 `end`；
- PM2 切换/健康检查/本机路由检查失败发 `failed`；
- 旧 release 重启并通过 `/api/health` 后发 `rolled_back`，`version` 填旧版本；
- `-CancelPlan` 发 `cancelled`；Ctrl+C 也会尽力发送 `cancelled`。

配置示例（地址/token 由雨城通运维提供，待联调填写，不要提交真实值）：

```env
YCT_OPS_NOTIFY_URL="https://<雨城通运维提供的地址>"
YCT_OPS_NOTIFY_TOKEN="<雨城通运维提供的 token>"
# 可选；YCT_OPS_NOTIFY_TOKEN 为空时才读取
YCT_OPS_NOTIFY_TOKEN_FILE=""
YCT_OPS_NOTIFY_TIMEOUT_MS=7000
YCT_OPS_NOTIFY_ENABLED=true
```

未配置 URL/token 时只记录 info 日志并跳过，部署照常完成。relay 不可达/超时只打印脱敏 warning，不改变部署脚本退出码。

手动补发（在部署根目录执行）：

```powershell
node scripts/ops-notify.mjs start --env-file .env --summary "手动更新" --expected-minutes 10
node scripts/ops-notify.mjs status --env-file .env
node scripts/ops-notify.mjs end --env-file .env
node scripts/ops-notify.mjs failed --env-file .env --reason "健康检查未通过"
node scripts/ops-notify.mjs rolled_back --env-file .env --version 2026.11.22 --reason "已回滚到上一版本"
node scripts/ops-notify.mjs cancelled --env-file .env
```

完整字段、`--dry-run`、`--update-id`、`--force` 和失败行为见 `docs/ops-notify.md`。

注意：下载源码、安装依赖、构建、`db:push` 等尚未影响线上服务的前置步骤失败时，因为还没发 `start`，不会自动发 `failed`；这是为了避免把纯构建失败误报成线上更新失败。

### 5.4 管理后台新动态 QQ 私聊提醒

管理后台出现新的待审核/待处理事项时，后端会通过 QQ 机器人私聊提醒管理员。与发布运维提醒使用不同配置：

```env
# 远程服务器填写可转发到 QQ 机器人 /admin-activity 的 HTTPS relay 地址
YCT_QQ_BOT_ADMIN_ACTIVITY_URL="https://<雨城通提供的管理后台动态 relay 地址>"
YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN="<relay 使用的 Bearer token>"
YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN_FILE=""
YCT_QQ_BOT_ADMIN_ACTIVITY_TIMEOUT_MS=7000
YCT_QQ_BOT_ADMIN_ACTIVITY_ENABLED=true
# 可选：本地待发送队列目录，默认 <部署根目录>/.ldpass-admin-activity（独立包会 chdir 到部署根目录）
LDPASS_ADMIN_ACTIVITY_STATE_DIR=""
LDPASS_ADMIN_ACTIVITY_FLUSH_INTERVAL_SECONDS=30
```

未配置时跳过；relay 暂时不可用时事件会进入本地队列等待补发，不影响业务请求。事件范围、请求契约和失败行为见 `docs/admin-activity-notify.md`。

## 6. 进程

建议只保留一个常驻进程：

- Web：`pnpm --filter @ldpass/web start`

如果服务器只提供 npm，可以在宝塔进程守护里使用：

```powershell
npx --yes pnpm@10.14.0 --filter @ldpass/web start
```

`/api/*` 现在由 Next Route Handler 承接，内部会启动后端 application context。Webhook 调度器和操作链接过期清理器随这个 context 以单例方式运行；生产环境可以把 `/api/health` 作为启动后的预热和健康检查入口。后续如果加入更重的 BDSLM 长轮询、异步导出 CSV、批量提醒或多实例部署，可以新增 worker 进程承接这些后台任务，不要把长轮询任务塞进请求路径。

## 7. Nginx 反向代理

推荐域名形态：

- Web：`https://pass.example.com`
- API：`https://pass.example.com/api`

Nginx 反代规则只需要把整站转发到 Next.js Web 本地端口，`/api/` 不再需要单独转发到 3201 之类的 API 端口。需要保留：

- `Host`
- `X-Forwarded-For`
- `X-Forwarded-Proto`
- `X-Real-IP`

如果未来重新拆出独立 API 域名，需要额外检查 Cookie Domain、CORS、SameSite 和 HTTPS 设置；当前全 Next.js 架构默认同源。

## 8. 数据库

- 当前 MVP 同步 schema 使用 `pnpm db:push`。
- 正式 migration 文件建立后，生产迁移改用 `pnpm db:deploy`。
- 备份至少包含 SQLite 数据库文件、`.env` 密钥、上传资源目录。
- SQLite 备份时需要一起保留 `data\ldpass.sqlite`、`data\ldpass.sqlite-wal`、`data\ldpass.sqlite-shm`。
- 审计日志永久保留，重型上下文后续通过压缩、摘要或本机归档降低空间压力。
- 第一阶段不做站外审计归档，但要启用剩余磁盘空间检测和管理员提醒。

## 9. PWA 与兼容

- 最低目标为 Android WebView 114 与 Safari 17。
- PWA 离线能力只缓存卡券基础信息和静态资源；私有卡券数据由登录后的前端调用 `/api/wallet/offline-snapshot` 后写入浏览器本地快照。
- Service Worker 不缓存 `/api/*` 请求，避免把带 cookie 的私有接口响应放进共享缓存。
- 离线状态不能领取卡券、核销、调整额度、执行敏感操作。
- 前端避免依赖过新的浏览器 API；新增 API 前需要检查兼容性。

离线钱包的验证方式：

1. 使用普通用户登录并打开首页，确认顶部出现离线卡券同步时间。
2. 停止 Next.js Web 进程或临时断网。
3. 刷新首页，应仍能看到最近同步过的基础卡券信息。
4. 此时详情流水、核销确认、排序、删除等写操作应显示离线提示，不允许显示成功。

## 10. 回滚

回滚顺序建议：

1. 停止 Web 进程。
2. 切回上一版发布目录。
3. 重启 Web。
4. 检查 `/api/health`。
5. 如果数据库迁移不可逆，不要直接回滚代码，需要先准备数据修复脚本。

`deploy-windows-bt.ps1` 在 PM2 切换失败时会自动执行上述回滚；旧版本重启并通过 `/api/health` 后，会向运维提醒 relay 发送 `rolled_back`（`version` 为旧版本）。如果回滚本身失败，只发送 `failed`，不会发送 `rolled_back`。

## 11. 常见故障排查

### 11.1 `db:push` 报 SQLite 文件错误

默认 SQLite 不需要连接独立数据库服务。如果 `db:push` 报 schema engine、permission denied、unable to open database file 等错误，优先检查：

- `.env` 是否存在，且 `DATABASE_URL` 是否不是示例值。
- `DATABASE_URL` 是否仍为 `file:./data/ldpass.sqlite` 或一个有效 SQLite 文件地址。
- 仓库根目录是否存在 `data` 目录。
- 当前 Windows 用户或宝塔进程守护用户是否有应用目录写入权限。
- 数据库文件是否被杀毒软件、备份软件或另一个进程长时间锁定。

本机检查命令：

```powershell
New-Item -ItemType Directory -Force .\data
Test-Path .\data
```

### 11.2 注册页服务器验证按钮像没反应

服务器验证注册同时依赖 Next.js 应用、SQLite 文件和 BDSLM 聊天接口。排查顺序：

1. 打开 `/api/health`，确认 Next.js API Route 能返回 200。
2. 检查 `data\ldpass.sqlite` 是否存在，确认 Web 进程有读写权限。
3. 检查 Web 进程使用的 `.env` 中 `DATABASE_URL` 是否正确。
4. 检查 `BDSLM_BASE_URL` 是否能访问。
5. 如果 BDSLM 偶发慢响应，可以调大 `BDSLM_REQUEST_TIMEOUT_MS`，但不要设置得过长，否则用户会感觉按钮卡住。

当前前端请求超时为 15 秒；后端单次 BDSLM 请求默认 5 秒。超时后页面应显示明确错误，不应长期停在“创建中”。

### 11.3 页面能打开，但搜索、主题、分类等按钮都没反应

如果页面 HTML 能返回 200，但浏览器控制台或请求面板里出现 `/_next/static/chunks/app-pages-internals.js`、`./543.js` 等 Next.js chunk 404，通常是开发服务运行时又执行了 `next build` 或 `pnpm build`，导致 `.next` 目录里的开发产物和生产产物混在一起。

生产环境还需要检查 Nginx 是否单独接管了 `/_next/static/*`。如果存在类似下面的配置：

```nginx
location ^~ /_next/static/ {
    alias D:/wwwroot/ldpass/shared-next-static/;
}
```

则页面 HTML 由 Next.js 当前进程生成，但 JS/CSS 由另一个共享静态目录提供。共享目录复制不完整、没有包含当前 release 的 `.next/static`，或者 Nginx 没有 reload，都可能出现“部分 chunk 200、部分 chunk 404”。当前推荐默认让 `/_next/static/*` 也反代给 Next.js；`scripts\deploy-windows-bt.ps1` 在未传入 `-EnableSharedNextStatic` 时会停用它曾经生成的 `000-next-static.conf`。

生产环境如果只有旧 hash 的 chunk 404，例如浏览器还在请求上一版的 `/_next/static/chunks/app/admin/page-*.js`，而直接访问当前 `/admin` 或 `/provider/*` 页面看到的新 chunk 都是 200，通常是旧 HTML、旧 Service Worker 缓存或仍打开的旧标签页和新部署静态资源不一致。当前前端对管理页面使用按请求渲染并发送 `no-store`，Service Worker 不缓存 `/admin/*`、`/provider/*` 和 `/_next/static/*`，检测到 Next 静态资源加载失败时还会自动刷新一次。修复代码完成构建后，必须把同一 release 的 `.next/server` 与 `.next/static` 一起发布，并确保反向代理将 `/_next/static/*` 转发给这个 Next.js 进程；仅刷新浏览器无法修复服务器端缺少当前 hash 文件的情况。

本地开发时按以下顺序恢复：

```powershell
Stop-Process -Id <当前 3200 端口对应的 PID>
Remove-Item -Recurse -Force .\apps\web\.next
npx --yes pnpm@10.14.0 --filter @ldpass/web dev
```

查找 3200 端口 PID：

```powershell
Get-NetTCPConnection -LocalPort 3200 -State Listen | Select-Object LocalAddress,LocalPort,OwningProcess
```

开发服务恢复后，`/_next/static/chunks/app-pages-internals.js` 不应再返回 404。生产环境不要使用 `next dev`，应在停止旧 Web 进程后执行 `pnpm build`，再启动 `next start`。
