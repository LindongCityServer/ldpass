# 临东营造数字访问凭证

临东通负责确认持证资格和管理设备密钥。营造网关按**发卡方 UUID 与模板 UUID 的组合**决定工具范围，不信任卡片名称、卡号或临东通的管理角色。

## 配置

1. 备份目标库，在独立副本核对 [Prisma 模型](../packages/database/prisma/schema.prisma) 变更：新增 `AccessKey` 表、`AddPassToken.recipientUserId` 和 `access` 权益类型。独立包使用包根 `deploy-start.cmd` 或 `node deploy-start.mjs` 自动同步，无需重新构建。仅源码部署需要按仓库的 `db:push` 流程同步结构、重新生成客户端并构建 API 和 Web。不要用联调库替换现有库。
2. 仅在临东通与可信网关配置相同的 `LDPASS_ACCESS_SECRET`，例如随机生成 32 字节后转成十六进制。要求 32–256 个可见 ASCII 字符，不复用会话、发卡方、QQ 或网关原有密钥。轮换时在临东通临时保留 `LDPASS_ACCESS_SECRET_PREVIOUS`，待网关切换后清空。未配置时内部验证返回 503。不要在浏览器、命令行或日志中暴露服务密钥，代理也不要记录 Authorization 和请求体。
3. 通过临东营造官方发卡方创建两张「证件/钥匙」模板，权益为「访问资格」。施工证勾选服务器账号验证。审批启用后记录发卡方 UUID 和模板 UUID（不是版本 ID）。配置网关 `LDPASS_BASE_URL`（HTTPS，仅回环开发可用 HTTP）和 `LDPASS_ROLE_MAP`。将以下示例 UUID 替换为实际值：

```json
[
  {"providerId":"11111111-1111-4111-8111-111111111111","templateId":"22222222-2222-4222-8222-222222222222","role":"reader"},
  {"providerId":"11111111-1111-4111-8111-111111111111","templateId":"33333333-3333-4333-8333-333333333333","role":"builder"}
]
```

4. 网关安装新版依赖（MCP >=1.30,<2）。`AUTH_MODE=hybrid` 过渡时原 PAT 仍独立有效，清点回收后再切换为 `ldpass`。回滚到 `token` 模式需要保留原 PAT 数据库和 `TOKEN_PEPPER`。完整配置见 ldbuild 仓库 `docs/ldpass-gateway.md`。

## 发放和使用

发卡方按用户名单张定向发放，领取码绑定指定用户的 UUID，重发不改变目标。领取码有效期只限制领取时间，证件到期则终止资格。施工证对应的游戏账号必须已验证；网关还会单独检查，未验证时整证拒绝。

指定用户登录领取后，在卡包证件详情中打开「密钥管理」，输入设备名称并创建。页面默认勾选只读，施工需取消只读。勘察证取消只读也不能写。明文仅显示一次，用客户端的安全环境变量配置 MCP Bearer，无需转交管理员。卡号和领取码不是访问密钥。

每张证最多 5 把有效密钥，每把仅绑定一张证件，不合并权限。可选 7、30、90、180 天，实际期限以证件到期日为上限。单独撤销不影响其他设备。冻结证件、归档证件或封禁账号后旧密钥失效，恢复资格后需重新创建。访问凭证不能参与转赠、充值、余额调整或核销，操作链接也不能选择它作为消费目标。打开通知列表时同步密钥到期提醒（提前 7 天）。

## 接口与失联处理

- 钱包登录会话：`GET/POST /api/wallet/passes/:passId/access-keys`，创建请求 `{name,expiresInDays,readOnly}`；撤销 `POST /api/wallet/passes/:passId/access-keys/:keyId/revoke`。列表不返回明文或摘要。
- 独立服务 Bearer：`POST /api/internal/access/introspect` 请求 `{token}`；`POST /api/internal/access/status` 请求 `{keyIds}`，每批最多 100 个 UUID，返回 `{results}`。有效声明包含 `active,keyId,userId,passId,providerId,templateId,serverAccountVerified,readOnly,expiresAt`。该接口只提供给可信网关，不是发卡方公共 API。
- 首次访问及网关重启后需要在线验证。内存缓存每 60 秒同步，收到明确无效结果立即拒绝。状态未知时，自最后一次成功确认满 15 分钟停写、满 24 小时停读，已知到期时间不延长。正常同步有延迟，故障期间不能保证即时撤销。

## 本地验证

Windows 上两仓并排，ldbuild 已安装 `.venv` 和网关依赖，生成 Prisma 客户端并构建 API 后，在 ldpass 根目录运行：

```powershell
node --test apps/api/test/access.e2e.test.mjs
node apps/api/test/access-gateway.e2e.mjs
```

[专项测试](../apps/api/test/access.e2e.test.mjs) 默认通过 Prisma 初始化独立临时 SQLite。如果 Windows 受限环境无法启动 schema engine，且本机已有**同一版模型**的可信跨仓联调库，可临时将 `LDPASS_TEST_SCHEMA_FIXTURE` 设置为 `apps/api/test/.tmp` 下对应的 `gateway-数字-数字` 目录名。该选项需要支持 `node:sqlite` 的 Node.js，只复用表和索引定义，不复制数据，也不验证迁移流程；测试结束后清除此变量。

[跨仓脚本](../apps/api/test/access-gateway.e2e.mjs) 通过回环 HTTP 调用临东通接口，在进程内驱动 MCP，手动触发状态同步，验证工具数 19 → 12、直接写入被拒绝和撤销后 401。它不会连接正式 BDS。发布前另需浏览器验证领取、复制与撤销，核实游戏内命令权限、代理和服务间网络，并进行真机只读验收和回滚演练。
