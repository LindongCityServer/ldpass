# Node v24 独立包部署说明

本文档适用于 `pnpm package:standalone` 生成的 `dist/ldpass-node24` 独立包。服务器只需要已安装的 Node.js v24，不需要安装 pnpm 或 NestJS。Windows 服务器部署时直接调用包内 `deploy-start.cmd`，它会固定使用 `C:\node-v24\node.exe` 启动 `deploy-start.mjs`，准备运行目录并监听 `0.0.0.0:3200`。

## 0.4.0 升级必读（从 0.3.x 升级）

**必须同步数据库；没有新增的全站必填密钥。** 本包包含构建平台的原生依赖，Windows x64 产物请用 Windows x64 + Node.js 24.x。Linux 请在目标平台重新打包。独立包已含 Prisma CLI 和客户端，无需在服务器安装依赖或重新构建。

1. 停止旧进程和自动拉起任务。把原 `.env`、SQLite 主库及存在的 `-wal`、`-shm` 一起备份到发布目录之外，保留旧包、上传数据和通知状态目录。先用副本演练；确认运行账号对数据库文件及其父目录有读写权限。
2. 解压到新目录，沿用原 `.env` 和密钥，逐项对照 `.env.example`，不要用示例文件覆盖旧配置。确认 `DATABASE_URL` 指向原库，`PROJECT_DATA_PATH` 指向原数据目录。首次升级不要设置 `LDPASS_SKIP_DB_PUSH=true`。
3. 在包根目录执行 `deploy-start.cmd` 或 `node deploy-start.mjs`，不要直接执行 `start.mjs`。启动前会用 `prisma db push` 补齐 `AccessKey`、`QqBotQuickLinkRequest`、`AdminApiToken`（如尚未创建）、`AddPassToken.recipientUserId` 和相关索引；新版支持 `access` 权益。同步失败先停下排查，禁止强制重置或接受数据丢失。
4. 确认 `http://127.0.0.1:3200/api/health` 返回 `ok: true`，抽查旧账号登录、历史卡券和管理员后台。首次 QQ 登录可能新建待审核账号，检查审核流程。上线前在 `/admin/legal` 核对服务协议及隐私政策，补齐默认草案中的【】占位信息；数据库中已保存的文本不会被新默认值覆盖。

### 按需启用的功能

以下路径均相对于独立包根目录。未接入的功能保持关闭或留空即可。

- **数字访问凭证**：临东通和可信网关使用同一份独立的 `LDPASS_ACCESS_SECRET`（32–256 个非空格可见 ASCII 字符，建议 32 个随机字节转十六进制），仅轮换时临时设置 `LDPASS_ACCESS_SECRET_PREVIOUS`。未配置时内部验证返回 503。网关侧配置 HTTPS `LDPASS_BASE_URL` 和按发卡方、模板 UUID 配对的 `LDPASS_ROLE_MAP`。只允许可信网关访问 `/api/internal/access/*`，转发 `Authorization`，不要记录鉴权头或请求体。按 `docs/access-passes.md` 验证定向领证、只读限制及撤销。
- **QQ 机器人快速绑定**：默认 `QQ_BOT_VERIFIED_CONNECT_APP_ID` 留空，原网页绑定可继续使用。先配置 QQ 互联和 `QQ_BOT_LINK_SECRET`，按 `docs/qq-bot-quick-link.md` 核验历史绑定、私聊/群聊 `union_openid` 与网站 `openid` 的对应关系，确认机器人支持二次确认后才填入与 `QQ_CONNECT_APP_ID` 相同的值。不要用 `unionid` 替代。
- **管理员接口**：生产保持 `LDPASS_LOCAL_DEV_ADMIN_LOGIN=0`，无需配置本机校验地址。优先在 `/admin/api-tokens` 创建个人 Token；`LDPASS_ADMIN_API_TOKEN` 等同超级管理员，默认留空，仅在需要引导时临时设置独立随机值（至少 24 字符）。详见 `docs/backoffice-login-guide.md`。
- **两类通知**：发布提醒用 `YCT_OPS_NOTIFY_*`，后台动态用 `YCT_QQ_BOT_ADMIN_ACTIVITY_*`，各自配置 URL 和对应 Token 或 Token 文件。建议把 `LDPASS_OPS_STATE_DIR`、`LDPASS_ADMIN_ACTIVITY_STATE_DIR` 指到发布目录外不同的可写绝对路径，迁移旧状态和待发送队列。两者互不替代，分别按下文和 `docs/ops-notify.md`、`docs/admin-activity-notify.md` 验收。

回滚前停止写入，保留故障现场，核对升级后新增数据，再成套恢复旧包、旧库和原配置。不要直接让旧程序对新库执行结构同步。详见包根目录 `MIGRATION.md`。

## 构建打包

在开发机或 CI 的仓库根目录执行：

```powershell
pnpm install
pnpm package:standalone
```

产物位置：

- `dist/ldpass-node24/`：可直接上传的独立目录。
- `dist/ldpass-node24.tar`：Linux/macOS 默认生成未压缩归档。Windows 默认跳过 tar 归档，避免压缩 `node_modules` 时间过长或卡住。

当前打包脚本从根 `package.json` 读取版本号，并写入包内 `package.json` 与
`DEPLOYMENT-MANIFEST.json` 的 `version` 字段；清单同时记录 `builtAt` 和 `nextBuildId`，
可用于核对线上实际运行的构建。

Windows 上推荐直接上传 `dist/ldpass-node24/` 目录。如果确实需要归档，可以显式开启：

```powershell
$env:LDPASS_CREATE_TAR="true"
pnpm package:standalone
```

如果确实需要 gzip 压缩包，可以执行：

```powershell
$env:LDPASS_CREATE_TGZ="true"
pnpm package:standalone
```

本地反复调试启动脚本时，可以跳过归档以节省时间：

```powershell
$env:LDPASS_SKIP_ARCHIVE="true"
node scripts/package-standalone.mjs
```

## 服务器目录

推荐目录：

```text
/www/ldpass/
  current/        # 解压后的独立包
  data/           # SQLite 数据库文件，可软链到 current/data
  logs/
  backups/
```

上传后解压：

```bash
mkdir -p /www/ldpass/current
tar -xf ldpass-node24.tar -C /www/ldpass/current
cd /www/ldpass/current
cp .env.example .env
mkdir -p data logs
```

## 环境变量

编辑 `/www/ldpass/current/.env`，至少检查：

```env
DATABASE_URL="file:./data/ldpass.sqlite"
SESSION_SECRET="替换为至少 32 位随机字符串"
PROVIDER_API_KEY_SECRET="替换为另一段随机字符串"
WEBHOOK_SECRET_ENCRYPTION_KEY="替换为另一段随机字符串"
PASSWORD_PEPPER="替换为密码 pepper"
PIN_PEPPER="替换为 PIN pepper"
BDSLM_BASE_URL="https://example.com"
AUTH_COOKIE_DOMAIN="ldpass.shangxiaoguan.top"
AUTH_COOKIE_SECURE=true
PORT=3200
HOSTNAME=0.0.0.0
```

这些密钥不能再保留 `replace-with` 示例值：`deploy-start.mjs` 与 `start.mjs` 会在启动前检查，发现占位符或长度不足会直接退出。

### QQ 绑定（0.2.0 单聊，0.2.1 群聊）

如果要启用 QQ 官方机器人绑定能力，在 `.env` 中补充：

```env
# 与机器人侧完全一致，至少 24 位独立随机串；未配置时内部接口失败关闭（503）
QQ_BOT_LINK_SECRET="替换为独立随机串"
# 生成绑定网页链接的站点根地址；留空时回退 WEB_ORIGIN，再回退请求 Host
LDPASS_PUBLIC_ORIGIN="https://ldpass.example.com"
# 可选：绑定码/网页 token 的 HMAC 专用密钥；留空时使用 SESSION_SECRET
QQ_LINK_HASH_SECRET=""
```

接口契约、机器人调用示例和群聊限制见包内 `docs/qq-link-integration.md`。

### QQ 登录（0.3.0）

如果要启用「使用 QQ 登录」（QQ 互联网站应用），在 `.env` 中补充：

```env
QQ_CONNECT_ENABLED=true
# QQ 互联 APP ID / APP KEY；任一为空时登录页不显示入口，接口返回 503
QQ_CONNECT_APP_ID=""
QQ_CONNECT_APP_KEY=""
# 必须与 QQ 互联后台登记的网站回调地址逐字一致（协议 + 域名 + path），否则报 100010
QQ_CONNECT_REDIRECT_URI="https://ldpass.example.com/api/auth/qq/callback"
```

回调地址固定为 `<站点域名>/api/auth/qq/callback`。首次上线时 `deploy-start.mjs` 的 `prisma db push` 会补建 `QqConnectBinding` 表（本次发布同时补齐 0.2.1 的 `YctQqLink*` 三张表），无需手工迁移。

登录流程、state 设计、失败提示码与本地调试限制见包内 `docs/qq-connect-login.md`。

### 发布运维提醒（雨城通 QQ 机器人）

独立包内置 `ops-notify.mjs`。如果启用了雨城通运维提醒，在 `.env` 中补充（地址/token 由雨城通运维提供，待联调填写，不要提交真实值）：

```env
YCT_OPS_NOTIFY_URL="https://<雨城通运维提供的地址>"
YCT_OPS_NOTIFY_TOKEN="<雨城通运维提供的 token>"
# 可选：token 不写 .env 时从文件读取；TOKEN 为空才生效
YCT_OPS_NOTIFY_TOKEN_FILE=""
YCT_OPS_NOTIFY_TIMEOUT_MS=7000
YCT_OPS_NOTIFY_ENABLED=true
```

未配置 URL/token 时只记录 info 日志并跳过，本地开发和 CI 不受影响。完整契约、手动命令和失败行为见包内 `docs/ops-notify.md`。

`deploy-start.mjs` 会在启动 Next.js 前发起 `start`，在 `http://127.0.0.1:3200/api/health` 返回 `ok:true` 后发送 `end`；密钥校验失败、`prisma db push` 失败或启动失败会发送 `failed`。通知失败只记 warning，不改变启动/退出码。

手动补发（在独立包根目录）：

```powershell
node ops-notify.mjs start --env-file .env --summary "手动更新" --expected-minutes 10
node ops-notify.mjs status --env-file .env
node ops-notify.mjs end --env-file .env
node ops-notify.mjs failed --env-file .env --reason "健康检查未通过"
node ops-notify.mjs rolled_back --env-file .env --version 2026.11.22 --reason "已回滚到上一版本"
```

### 管理后台新动态 QQ 私聊提醒

此功能覆盖新用户注册、头像审核、发卡方申请及资料/API 密钥/Webhook 变更、卡面模板和票券字段审核、新争议、存储告警。

1. 在机器人服务器部署支持 `/admin-activity` 的雨城通 QQ 机器人版本，并在机器人环境文件中配置以下变量。

   ```env
   QQ_BOT_EVENT_PORT=8765
   QQ_BOT_EVENT_BIND=127.0.0.1
   QQ_BOT_ADMIN_ACTIVITY_TOKEN="填写至少 16 位随机串"
   QQ_BOT_ADMIN_ACTIVITY_STATE_PATH=state/admin-activity.json
   QQ_BOT_OPS_RECIPIENT_PATH=state/ops-recipients.json
   QQ_BOT_OPS_STATE_PATH=state/ops-reminders.json
   ```

2. 在临东通部署根目录的 `.env` 中填写发送配置。同机部署时，URL 可用 `http://127.0.0.1:8765/admin-activity`，token 与机器人端 `QQ_BOT_ADMIN_ACTIVITY_TOKEN` 一致。跨机部署时，填写能转发到该接口的 HTTPS relay 地址，并按 relay 的鉴权配置填写 token。

   ```env
   YCT_QQ_BOT_ADMIN_ACTIVITY_URL="https://<雨城通提供的管理后台动态 relay 地址>"
   YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN="<relay 使用的 Bearer token>"
   # 可选，TOKEN 为空时从文件读取。建议填写绝对路径。
   YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN_FILE=""
   YCT_QQ_BOT_ADMIN_ACTIVITY_TIMEOUT_MS=7000
   YCT_QQ_BOT_ADMIN_ACTIVITY_ENABLED=true
   # 建议填写部署目录之外的可写绝对路径，升级时保留队列。
   LDPASS_ADMIN_ACTIVITY_STATE_DIR="D:/wwwroot/ldpass/shared/admin-activity"
   LDPASS_ADMIN_ACTIVITY_FLUSH_INTERVAL_SECONDS=30
   ```

   Linux 可将队列目录设为 `/www/ldpass/shared/admin-activity`。留空时队列位于运行时工作目录的 `.ldpass-admin-activity` 下，当前独立包运行时工作目录为 `apps/web`。相对的 token 文件路径也按运行时工作目录解析。

3. 管理员先加机器人好友并私聊发送 `/运维`，让机器人记录接收人。接收人沿用运维提醒的好友列表。
4. 保存配置后重启机器人和临东通。在机器人服务器访问 `http://127.0.0.1:8765/health`，确认返回 `adminActivity: true`。跨机 relay 需转发 JSON 请求体与鉴权信息，并允许上述临东通事件类别。
5. 通过临东通提交一条真实的待审核事项，例如新用户注册申请，确认收到私聊。日志中可按 `[admin-activity]` 查看发送结果。QQ 主动消息失败并进入机器人 pending 时，私聊 `/运维` 可补发。

临东通运行环境需要能够访问配置的 relay，且运行账号需要具备队列目录读写权限。更新部署包时保留外置队列目录，以及机器人接收人与 pending 状态。新配置会在进程重启后生效。

发送端会在 relay 暂时不可用时保留队列并定时重试。完整事件范围、两端配置和排查方法见包内 `docs/admin-activity-notify.md`。

### 更换 pepper（已有用户数据时）

不要把旧 pepper 直接覆盖掉，否则所有已存密码和 PIN 哈希都会立即失效。正确顺序：

1. 把当前 `PASSWORD_PEPPER`、`PIN_PEPPER` 的旧值分别填入 `PASSWORD_PEPPER_LEGACY`、`PIN_PEPPER_LEGACY`。
2. 再把 `PASSWORD_PEPPER`、`PIN_PEPPER` 换成新的随机值并重启。
3. 用户下次成功登录或校验 PIN 时，系统会用新 pepper 重算哈希并自动写回数据库。
4. 确认所有用户与发卡方账号都完成迁移后，删除两个 `*_LEGACY` 变量。

更换 `WEBHOOK_SECRET_ENCRYPTION_KEY` 或 `PROVIDER_API_KEY_SECRET` 时，同样先把旧值填入对应的 `WEBHOOK_SECRET_ENCRYPTION_KEY_LEGACY`、`PROVIDER_API_KEY_SECRET_LEGACY`，旧密文仍可解密。注意 API Key 的 HMAC 指纹无法迁移，更换 `PROVIDER_API_KEY_SECRET` 后已发出的 API Key 必须重新签发。

### 登录与 PIN 限流

`AUTH_LOGIN_*`、`AUTH_PIN_*` 控制内存限流阈值，默认同一账号 5 次失败后锁定 15 分钟，同 IP 20 次。部署在反向代理之后时保持 `TRUST_PROXY_HEADERS=true`；直接暴露公网时设为 `false`。

`file:./data/ldpass.sqlite` 会解析到独立包根目录下的 `data/ldpass.sqlite`。如果要把数据放到共享目录，可以把 `data` 做成软链，或改成绝对路径。

启动脚本会把相对的 SQLite `DATABASE_URL` 规范化为绝对路径，避免 Next.js standalone 进入 `apps/web` 工作目录后误读到另一个空数据库。

`AUTH_COOKIE_DOMAIN` 只填写域名，不要填写 `https://`、路径或端口；例如填写 `ldpass.shangxiaoguan.top`。如果不填写，会使用浏览器当前访问域名作为 host-only cookie。生产 HTTPS 部署建议保持 `AUTH_COOKIE_SECURE=true`；只有本地 HTTP 调试时才设置为 `false`。

## 数据迁移和升级

部署包自带 Prisma CLI。每次执行 `deploy-start.cmd` 时，启动脚本都会先运行 `prisma db push`，把当前 SQLite 数据库结构同步到新包内的 Prisma schema。因此迁移重点是：让新包读到原来的 SQLite 数据文件。

### 第一次从旧部署迁到独立包

先停止旧服务，避免复制过程中 SQLite 还在写入。然后在旧部署目录的 `.env` 中找到 `DATABASE_URL`：

```env
DATABASE_URL="file:./data/ldpass.sqlite"
```

如果是相对路径，它相对于旧部署进程的工作目录。把旧库文件复制到新包的数据目录：

```powershell
mkdir D:\wwwroot\ldpass\current\data
copy D:\old-ldpass\data\ldpass.sqlite D:\wwwroot\ldpass\current\data\
copy D:\old-ldpass\data\ldpass.sqlite-wal D:\wwwroot\ldpass\current\data\ 2>$null
copy D:\old-ldpass\data\ldpass.sqlite-shm D:\wwwroot\ldpass\current\data\ 2>$null
```

必须把 `ldpass.sqlite`、`ldpass.sqlite-wal`、`ldpass.sqlite-shm` 作为一组迁移；后两个文件不存在时可以忽略，但不能在它们存在时只复制主库文件。迁移完成后保持：

```env
DATABASE_URL="file:./data/ldpass.sqlite"
```

第一次启动新包时，`deploy-start.cmd` 会在这份旧数据上补齐新表，例如 `WalletActionLink`、`OutboxEvent`、`PlatformStatus`、`PlatformThemeScheduleEntry`。

### 后续发布新包

推荐把数据库放在固定共享目录，避免每次换包都搬数据：

```text
D:\wwwroot\ldpass\
  current\        # 当前独立包
  data\           # 固定 SQLite 数据目录
  backups\
```

此时 `.env` 建议写绝对路径：

```env
DATABASE_URL="file:D:/wwwroot/ldpass/data/ldpass.sqlite"
```

发布新包时：

1. 停止当前服务。
2. 备份 `D:\wwwroot\ldpass\data\ldpass.sqlite*` 到 `backups`。
3. 解压新包到新的 `current` 目录。
4. 复制旧 `current\.env` 到新 `current\.env`。
5. 执行 `.\deploy-start.cmd`。

如果暂时仍把数据库放在 `current\data` 里，那么每次替换 `current` 前，都要先把旧 `current\data\ldpass.sqlite*` 复制到新 `current\data\`，再启动新包。

## 代理缓存取证与 Nginx 配置

独立包内含 `scripts\proxy-cache-diagnostic.mjs` 和 `scripts\ensure-nginx-private-routes.ps1`。诊断工具只使用 GET，分别请求普通 `/admin` 与诊断 query，逐个检查两份 HTML 引用的 `/_next/static/*`，比较资源集合，并在发现共享缓存命中、敏感 HTML `max-age>0` 或资源 404 时以非零退出。它不发送 purge、ban 或清缓存请求：

```powershell
node scripts\proxy-cache-diagnostic.mjs --base-url https://ldpass.shangxiaoguan.top --route /admin --diagnostic-query ldpass_diagnostic=041
```

若普通页面命中旧 HTML，而带 query 页面 MISS 且新资源全部 200，通常表示外层 Nginx 缓存了旧 HTML。应用的 `no-store` 不能抵消 Nginx `proxy_ignore_headers` 等 ignore 规则。可先预览，再生成独立 include：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\ensure-nginx-private-routes.ps1 -Preview
powershell -ExecutionPolicy Bypass -File scripts\ensure-nginx-private-routes.ps1 -ExistingConfigPath C:\BtSoft\nginx\conf\vhost\ldpass.conf -OutputPath C:\BtSoft\nginx\conf\proxy\ldpass-private-routes.conf
```

脚本不会猜生产凭据、修改未知站点 root、reload Nginx 或清理缓存。首次生成要求指定存在的 `-ExistingConfigPath`，默认拒绝覆盖已有输出文件，`-Force` 才允许覆盖生成文件。它会检测已有 exact 或普通/prefix `location`，发现冲突就停止并要求人工处理，生成 `/admin`、`/admin/`、login、lindong-client、provider、account 和 `/api`（含 `/api/auth`、`/api/session`）的 `proxy_cache off`、`proxy_no_cache`、`proxy_cache_bypass`、转发头和 `no-store` 片段。请人工确认该文件已在目标 `server {}` 中 include，执行 `nginx -t` 后再按站点流程 reload。`/_next/static/` 继续由 Next 或明确的 immutable 静态缓存 location 提供。

## 部署并启动

确认服务器 Node 版本：

```powershell
C:\node-v24\node.exe -v
```

确认输出为 `v24.x.x`。如果服务器默认 `node` 还是 `v18.6.0`，不要直接执行 `node deploy-start.mjs`。

Windows 服务器直接调用包内启动脚本：

```powershell
cd D:\wwwroot\ldpass\current
.\deploy-start.cmd
```

`deploy-start.cmd` 默认调用 `C:\node-v24\node.exe`。如果 Node v24 安装在其他目录，可以先设置：

```powershell
$env:LDPASS_NODE24="D:\runtime\node-v24\node.exe"
.\deploy-start.cmd
```

如果云服务器后台需要拆分“启动程序 / 参数 / 工作目录”，可以这样填：

- 启动程序：`C:\node-v24\node.exe`
- 工作目录：`D:\wwwroot\ldpass\current`
- 启动参数：`D:\wwwroot\ldpass\current\deploy-start.mjs`
- 监听端口：`3200`

`deploy-start.mjs` 会做这些事：

- 检查当前 Node 是否为 v24。
- 读取 `.env`，并强制 `NODE_ENV=production`、`PORT=3200`。
- 创建 `data/` 和 `logs/`。
- 设置 `PROJECT_ROOT_PATH` 与 `PROJECT_DATA_PATH`。
- 执行 `prisma db push`，把 SQLite 数据库结构同步到当前 schema。
- 前台启动 Next.js 生产服务，适合交给云服务器后台、宝塔进程守护或 systemd 托管。

数据库结构同步不会携带 `--accept-data-loss`。如果 schema 变更会导致删列或删表，启动脚本会失败并保留原数据库，需要先备份并在维护环境中手动处理。已经手动同步过数据库时，可以设置 `LDPASS_SKIP_DB_PUSH=true` 跳过这一步。

健康检查：

```powershell
curl http://127.0.0.1:3200/api/health
```

`deploy-start.mjs` 也用这个地址判断新版本是否启动成功，并在通过后发送运维提醒 `end`。

Linux 服务器则需要确保 `node -v` 已经是 `v24.x.x`，或在进程管理器里填写 Node v24 的绝对路径，然后执行：

```bash
cd /www/ldpass/current
node deploy-start.mjs
```

## systemd 示例

```ini
[Unit]
Description=Ldpass Next standalone
After=network.target

[Service]
Type=simple
WorkingDirectory=/www/ldpass/current
ExecStart=/usr/local/bin/node /www/ldpass/current/deploy-start.mjs
Restart=always
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```

保存为 `/etc/systemd/system/ldpass.service` 后：

```bash
systemctl daemon-reload
systemctl enable --now ldpass
journalctl -u ldpass -f
```

## Nginx 反代

整站反代到 Next.js，不要再单独配置 Nest API 端口：

```nginx
location / {
    proxy_pass http://127.0.0.1:3200;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

`/api/*` 现在由 Next Route Handler 承接。
