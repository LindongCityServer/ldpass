# QQ 互联登录接入说明

本文档说明临东通如何接入 QQ 互联（网站应用 OAuth2.0）实现「使用 QQ 登录」，包括配置项、回调地址规则、已实现的接口和当前限制。

## 1. 与「QQ 机器人绑定」的区别

项目里已有的 `docs/qq-link-integration.md` 是 **QQ 官方机器人** 的账号绑定（`YctQqLink`，机器人事件里的 openid）。

本文档说的是 **QQ 互联网站应用登录**（用户在网页上点「QQ 登录」）：

- 身份来源不同：QQ 互联的 openid 按 appid 隔离，和机器人事件里的 openid 不是同一个身份空间。
- 数据表不同，登录绑定记在 `QqConnectBinding`，机器人绑定记在 `YctQqLink`，两类绑定分别管理。
- 机器人绑定同一个互联 AppID 并验证 `union_openid` 对应关系后，可以通过[快速绑定接口](./qq-bot-quick-link.md)匹配已有 QQ 登录身份，由原发送者确认后建立机器人绑定。普通查询不会自动关联。

## 2. 前置条件

1. 在 [QQ 互联](https://connect.qq.com/manage.html) 创建「网站应用」，拿到 **APP ID / APP KEY**。
2. 域名已完成 ICP 备案，且备案主体与 QQ 互联开发者认证主体一致。
3. 后台登记「网站回调地址」，规则见下一节。
4. 审核通过前，只有开发者注册的 QQ 号能完成登录；审核通过后才对全部 QQ 用户开放。

## 3. 回调地址

本项目的回调固定为：

```text
https://<站点域名>/api/auth/qq/callback
```

对生产环境即 `https://ldpass.shangxiaoguan.top/api/auth/qq/callback`。

QQ 互联的校验规则（见[官方 FAQ](https://wiki.connect.qq.com/%E5%9B%9E%E8%B0%83%E5%9C%B0%E5%9D%80%E5%B8%B8%E8%A7%81%E9%97%AE%E9%A2%98%E5%8F%8A%E4%BF%AE%E6%94%B9%E6%96%B9%E6%B3%95/)）：

- **协议 + 域名 + path 必须完全一致**，不做前缀匹配；不一致返回 `100010`。
- 多个地址用英文分号 `;` 分隔，总长 ≤ 1024。
- 不支持 `localhost`，也不能带端口，必须是公网可达域名。
- 不能带 `#`；追加查询参数可以，但域名与 path 部分必须一致。
- 修改回调地址不需要重新审核，缓存最迟约 30 分钟同步。

## 4. UI 规范（审核重点）

QQ 互联的[网站前端页面规范](https://wiki.connect.qq.com/%e7%a7%bb%e5%8a%a8%e5%ba%94%e7%94%a8%e6%8e%a5%e5%85%a5%e6%b5%81%e7%a8%8b%ef%bc%88%e6%94%b9%ef%bc%89test/)对按钮有硬性要求，2026-12 的审核就是按「未放置QQ登录按钮位置放置不规范」被驳回的：

1. **必须使用腾讯提供的标准「QQ登录」标识**，图标不得改动、不得自行绘制或用通用图标代替。
2. **放在登录页和注册页的主要位置**，要易于查找；官方示例是单独一个「其他登录方式」区块。
3. 中小规格标识旁建议加「QQ登录」「QQ账号登录」等说明文字。

当前实现：

- 采用规范的 1.3 形式「16×16 小图标 + 文字链接」：图标为官方 `Connect_logo_1.png`（`apps/web/public/brand/qq_login_16x16.png`，未做任何修改），文字用官方的「QQ登录」。
- 大按钮素材也保留了：`qq_login_230x48.png`（长图标）、`qq_login_170x32.png`，需要换回大按钮时直接替换组件里的 `<img>` 即可。
- 统一组件 `apps/web/app/qq-login-entry.tsx`，渲染「其他登录方式」分隔线 + 官方标识，外层胶囊按钮样式与站内次级操作一致；链接带 `target="_top"`，iframe 嵌入场景下自动隐藏。
- 已接入首页访客区、`/login`、`/register` 三个位置。
- 账户页「QQ 登录」对话框可查看绑定昵称、头像与最近登录时间，并支持解绑（`/account`）。

不要再把入口做成普通的 `.secondary-action` 文字按钮，也不要放在「取消/继续」下面当第三级操作——这两点正是上次被驳回的原因。

## 5. 配置项

| 变量 | 说明 |
| --- | --- |
| `QQ_CONNECT_ENABLED` | 设为 `false` 时关闭入口，默认开启。 |
| `QQ_CONNECT_APP_ID` | QQ 互联 APP ID。 |
| `QQ_CONNECT_APP_KEY` | QQ 互联 APP KEY，仅服务端使用，不要下发到前端。 |
| `QQ_CONNECT_REDIRECT_URI` | 必须与后台登记的回调地址逐字一致。留空时按 `LDPASS_PUBLIC_ORIGIN` / `WEB_ORIGIN` + `/api/auth/qq/callback` 推导，仅适合本地排查。 |

`APP_ID` / `APP_KEY` 任一为空时，登录页不会显示「使用 QQ 登录」入口，接口返回 503。

## 6. 已实现的接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/auth/qq/status` | 返回 `{ enabled }`，前端据此决定是否显示入口。 |
| GET | `/api/auth/qq/start?redirect=/account&origin=/login` | 生成 state、写入签名 Cookie，302 跳转到 QQ 授权页。`redirect` 只接受站内相对路径；`origin` 用于失败时回到发起页（仅允许 `/`、`/login`、`/register`、`/account`）。 |
| GET | `/api/auth/qq/callback` | QQ 回调。校验 state → 换 access_token → 取 openid → 一键开通 / 绑定 / 登录 → 302 回站内。 |
| GET | `/api/auth/qq/binding` | 返回当前账号的 QQ 登录绑定（昵称、头像、绑定时间、最近登录）。 |
| DELETE | `/api/auth/qq/binding` | 解绑当前账号的 QQ 登录身份。 |

### 登录流程

1. **已绑定**：直接建立会话，回到 `redirect`（默认 `/account`）。
2. **未绑定，且当前已登录**：把这个 QQ 绑定到当前账号，跳 `/account?qq=bound`。
3. **未绑定，且当前未登录（一键开通）**：按 QQ 互联「输入 QQ 账号登录后享有与注册用户同等权限」的审核要求自动创建 `PendingReview` 账户——用户名取 QQ 昵称（仅保留文字/数字/下划线/连字符，截断 16 字）加 4 位随机后缀；邮箱为 `qq-<随机>@ldpass.local` 这类不可投递占位地址；密码哈希写为 `nopass$` 占位标记，账号只能通过 QQ 登录，审核通过后可在账户页设置密码；未设置头像时使用 QQ 头像；同时发布 `UserRegistrationSubmitted` 事件供管理员审核。登录后跳 `/account?qq=welcome`。

### 回调结果

| 结果 | 跳转 |
| --- | --- |
| 已绑定的 QQ | 建立会话，回到 `start` 时传入的 `redirect`（默认 `/account`） |
| 首次 QQ 登录（自动开通） | `/account?qq=welcome` |
| 未绑定，且当前已登录 | 绑定到当前账号，跳 `/account?qq=bound` |
| state 失效或校验失败 | `<origin>?qq=state` |
| 用户取消授权 | `<origin>?qq=denied` |
| 换取 token / openid 失败 | `<origin>?qq=failed` |
| QQ 已绑定到其他账号 | `<origin>?qq=conflict` |
| 当前账号未激活 | `<origin>?qq=inactive` |
| 绑定账号已被删除 | `<origin>?qq=unavailable` |
| 未配置或已关闭 | `<origin>?qq=disabled` |

`<origin>` 是发起登录的页面，默认 `/login`。

## 7. state 设计

- 每次点击登录生成随机 state，载荷（state、回跳路径、发起页、过期时间）经 `HMAC-SHA256(SESSION_SECRET)` 签名后放进 `ldpass_qq_state` Cookie。
- Cookie 为 `HttpOnly` + `SameSite=Lax` + `Path=/api/auth/qq`，10 分钟有效。
- 回调时同时校验签名和 state 是否一致（常量时间比较），校验后立即在浏览器侧清除 Cookie；服务端不落库存 state，重放防护依赖 QQ 授权码本身 10 分钟且一次性有效。
- 回跳路径只允许站内相对地址，拒绝 `//`、`/api/`、反斜杠和控制字符，避免开放重定向；发起页走固定白名单。

## 8. 本地开发的限制

QQ 互联不接受 `localhost` 回调，所以**本地 3200 端口无法完成整条链路**：

- 可以验证：点击入口会 302 到 `graph.qq.com`，state Cookie 正确写入，回调路由存在且拒绝非法 state。
- 无法验证：QQ 授权后跳回本机。回调会落到登记的线上地址，需要线上已经部署这套代码。

要在本地跑通全链路，需要把 3200 端口映射到一个已备案的公网 HTTPS 域名，并把该地址登记进 QQ 互联后台。

## 9. 法律文本

服务协议与隐私政策已重写并包含 QQ 互联相关条款（授权的 openid / unionid / 昵称 / 头像、与腾讯的必要信息交互、解除绑定与撤回授权）：

- 默认文本在 `apps/api/src/modules/legal/default-documents.ts`，仅对**尚未保存过**法律文档的部署生效。
- 已经运行中的站点，需要在 `/admin/legal` 把两份文本重新保存一次；可直接从 `docs/legal/terms.md` 与 `docs/legal/privacy.md` 复制。

## 10. 账户权利相关接口

隐私政策承诺的查阅、复制、删除、注销，对应以下实现：

| 能力 | 实现 |
| --- | --- |
| 查阅 / 复制 | `GET /api/auth/account/export` 返回 JSON 副本（账户、设备、QQ 登录与机器人绑定、卡券、流水、核销请求、争议、通知），不包含会话令牌、密码/PIN 哈希、设备指纹与 API 密钥。账户页「导出我的数据」直接下载。 |
| 设置密码 | 一键开通的账户密码哈希以 `nopass$` 前缀标记，`POST /api/auth/account/password` 在不传 `currentPassword` 时直接设置新密码；账户页的密码对话框会自动隐藏「当前密码」。 |
| 注销 | `POST /api/auth/account/delete`：有密码的账户提交 `password`；无密码账户提交 `confirmUsername`（当前用户名）。注销会登出、撤销会话与设备、解除 QQ 登录与机器人绑定、匿名化用户名/邮箱/服务器 ID/注册 IP，并脱敏审计日志。 |
| 撤回授权 | `DELETE /api/auth/qq/binding`（QQ 登录）、`DELETE /api/account/qq-links/:id`（机器人绑定）。 |
| 管理兜底 | `/admin/qq-bindings` 可按用户/打码 openid 查看 QQ 登录绑定和机器人绑定，并由管理员解除；后台动作写入审计日志。 |

> 待审核（PendingReview）账户按现有产品规则不能使用账户设置类功能，因此设置密码需要等审核通过；注销不受此限制。

## 11. 后续待办

- UnionID 多应用打通（QQ 互联同一开发者下的多个应用可共享 unionid）。
- 把 QQ 登录事件补充到审计明细（目前只发 `UserLoggedIn` 与 `UserRegistrationSubmitted` 事件）。
- 邮箱与用户名的自助修改（当前只能由管理员处理）。
