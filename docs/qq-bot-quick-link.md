# QQ 机器人快速绑定

## 启用前验证

此能力通过机器人事件 `author.union_openid` 查找已有的 QQ 互联 `openid`，需要原发送者再次确认。默认关闭，原有网页绑定继续可用。

1. 在机器人后台关联临东通使用的 QQ 互联 AppID。
2. 用多个已知 QQ 账号分别进行网站 QQ 登录、机器人私聊和群聊。在受控环境比对 `author.union_openid` 与 `QqConnectBinding.openId`，确认同账号一致、不同账号隔离。只开放验证过的场景。
3. 检查历史 QQ 登录绑定是否都来自当前互联 AppID。现有登录绑定表没有记录来源 AppID，曾更换 AppID 的部署需要先核实或让用户重新授权。
4. 将 `QQ_BOT_VERIFIED_CONNECT_APP_ID` 配置为与 `QQ_CONNECT_APP_ID` 相同的互联 AppID，并保持 QQ 互联配置有效。留空关闭快速绑定。
5. 启用前用 `deploy-start.cmd` 或 `node deploy-start.mjs` 同步数据库结构。新增表 `QqBotQuickLinkRequest` 保存短期请求，与网页绑定令牌分开。仅源码部署需要另行生成 Prisma 客户端并构建 API。

`union_openid` 与 QQ 互联的 `unionid` 分开处理。快速绑定只精确匹配登录绑定的 `openId`，不会创建用户或登录会话。

## 机器人接入约定

沿用 `Authorization: Bearer <QQ_BOT_LINK_SECRET>`。以下接口仅供可信机器人服务端调用，字段必须取自已验证来源的真实消息事件。内部鉴权代表对机器人转发身份的信任。

用户主动发起快速绑定时调用 `POST /api/internal/qq-link/quick/prepare`。

```json
{
  "connectAppId": "与网站相同的互联AppID",
  "unionOpenId": "author.union_openid",
  "openId": "author.user_openid 或 author.member_openid",
  "scope": "group",
  "groupOpenId": "事件group_openid"
}
```

单聊使用 `scope=c2c`，省略 `groupOpenId`。

匹配到可用账号时返回 `ok=true`、`matched=true`、`token` 和 `expiresAt`。没有匹配时返回 `matched=false`，继续原有网页绑定流程。发起响应不含用户名、邮箱或完整互联身份。

机器人提示用户“检测到此 QQ 已关联临东通账号，发送 /确认快速绑定 完成本会话绑定”。机器人按发送者、会话类型和群保存短期 token。完整 token 不发到群里，不写日志，不提供给网页或其他用户。用户未确认时不调用确认接口。普通消息和 `/resolve` 查询不发起快速绑定。

用户明确确认后，从这次消息重新提取原始身份，调用 `POST /api/internal/qq-link/quick/confirm`，携带相同字段及 `token`。不要接受用户自己输入的 openid、目标 userId 或 AppID。

成功返回 `ok=true` 和标准 `link`，包含绑定 ID、用户 ID、用户名、scope、groupOpenId、createdAt。群内只回复通用成功提示，避免公开账号资料。随后按既有绑定接口处理业务。

## 绑定与撤回规则

- 发起和确认均校验当前 AppID 配置。请求短时有效且只能确认一次。
- 确认必须来自原发送者、同 scope、同群及相同 `union_openid`。
- 确认时重新检查原 QQ 登录绑定记录与账号状态。登录绑定删除后重新创建，旧请求失效。
- 同机器人 openid 已指向其他账号时返回冲突，保留现有绑定。
- 机器人解绑、账户页解绑和管理员解绑会使对应身份待确认请求失效。尚未完成绑定时，机器人 `/解绑` 也可以取消待确认请求。
- 普通查询不会恢复已解绑身份。用户需要重新主动发起并明确确认。
- QQ 登录绑定和已经完成的机器人绑定分别管理。解除 QQ 登录不会自动解除已完成的机器人绑定，可在账户页分别撤回。
- 快速绑定请求存放在独立表，网页 inspect、claim、confirm 等接口无法消费这些请求。

## 联调清单

覆盖默认关闭、AppID 不一致、未登录过的 QQ、空字段、同账号私聊与群聊、跨群确认、其他发送者确认、令牌过期和重复确认、QQ 登录解绑再绑定、账号禁用、历史绑定冲突、机器人和网页及管理员解绑后旧请求失效。联调通过前保持配置为空。

官方字段说明见[单聊事件](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_message_create.html)和[群 @ 事件](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/group_at_message_create.html)。官方字段说明没有逐值承诺它与网站 OAuth `openid` 的对应关系，因此启用前仍需实际验证。
