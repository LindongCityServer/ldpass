# 用户状态与权限排查

本文档梳理临东通 `User` 账户当前的角色、`UserStatus` 状态、状态流转以及各状态下可以访问的接口。以当前代码（`packages/database/prisma/schema.prisma`、`apps/api/src/modules/identity`、`apps/api/src/modules/admin`、`apps/api/src/shared/auth/session-auth.service.ts`）为准。

## 1. 角色

| 角色                                | 权限                                                                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `user`                              | 只能使用普通用户能力；不能访问 `/api/admin/*`。                                                                                             |
| `admin`                             | 账户为 `Active` 时，可以使用普通用户能力和管理员后台接口（`requireAdmin`）。                                                               |
| `super_admin`                       | 在 `admin` 基础上，可以指定/移除管理员、查看和管理其他管理员的 Token。全站业务后台接口目前与 `admin` 共用 `requireAdmin`，没有额外细分。 |

角色只决定“能访问哪一类接口”，实际是否放行还取决于账户状态。`super_admin` 只能通过 `seed:super-admin` 初始化脚本维护，用户后台不支持授予或降级该角色。

## 2. 用户状态总表

`UserStatus` 枚举共有 11 个值，但当前用户流程实际会写入的只有 6 个：`PendingReview`、`Rejected`、`WaitingServerVerification`、`Active`、`Suspended`、`Deleted`。

| 状态                      | 当前是否可达 | 进入方式                                                                 | 登录 / 会话                                                                                   | 可用能力                                                                                                                       | 退出方式                                                                 |
| ------------------------- | ------------ | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `Draft`                   | 否           | 无代码写入（历史枚举值）                                                 | 若库中存在，按非 `Active` 处理                                                                | 低于普通用户，只能访问受限账户能力                                                                                             | 由历史数据修复或管理员处置                                               |
| `PendingReview`           | 是           | 管理员审核注册、QQ 一键开通、待审核/被拒绝用户重新提交审核信息           | 可登录，但返回 `account_status` 并进入受限会话                                               | 查看会话、导出账户数据、补充审核信息、退出、注销（仅 `user` 角色）                                                             | 管理员通过 -> `Active`；管理员拒绝 -> `Rejected`；用户重提仍为 `PendingReview` |
| `WaitingServerVerification` | 是         | 使用服务器账号路径注册                                                    | 可登录，但进入受限会话                                                                        | 同上；等待服务器聊天验证码校验                                                                                                 | 验证成功 -> `Active`；管理员通过 -> `Active`；管理员拒绝 -> `Rejected`        |
| `Rejected`                | 是           | 管理员拒绝注册申请                                                       | 可登录，但进入受限会话                                                                        | 同上；可重新提交审核信息                                                                                                       | 重新提交 -> `PendingReview`；管理员通过 -> `Active`                      |
| `Active`                  | 是           | 管理员审核通过、服务器验证成功、seed 超级管理员、管理员解除封禁、Token 联调镜像创建 | 正常登录（管理员登录还要求角色与 PIN）                                                        | 完整普通用户能力；角色为 `admin` / `super_admin` 时还可访问管理员后台接口                                                     | 管理员封禁 -> `Suspended`；本人或管理员删除 -> `Deleted`                 |
| `Suspended`               | 是           | 管理员在用户目录封禁（仅 `user` 角色）                                   | 可登录，但进入受限会话                                                                        | 只能查看状态、导出数据、注销账户、退出；不能使用卡包业务                                                                       | 管理员解除封禁 -> `Active`；本人注销 -> `Deleted`                         |
| `Deleted`                 | 是           | 本人在账户页注销，或管理员在用户目录删除                                 | 登录直接失败（账户不存在或已删除）                                                            | 无                                                                                                                             | 终态                                                                     |
| `CodeRotated`             | 否           | 无代码写入（验证码轮换改的是 `ServerVerificationChallenge.status`，不是用户状态） | 若有历史数据，按非 `Active` 处理                                                       | 受限账户能力                                                                                                                   | 依赖管理员/历史数据处置                                                  |
| `Verified`                | 否           | 无代码写入（服务器验证成功直接写 `Active`）                              | 若有历史数据，按非 `Active` 处理                                                              | 受限账户能力                                                                                                                   | 依赖管理员/历史数据处置                                                  |
| `Approved`                | 否           | 无代码写入（管理员通过直接写 `Active`）                                  | 若有历史数据，按非 `Active` 处理                                                              | 受限账户能力                                                                                                                   | 依赖管理员/历史数据处置                                                  |
| `Failed`                  | 否           | 当前无用户流程写入（其他业务对象也有同名状态，如核销/补充请求）          | 若有历史数据，按非 `Active` 处理                                                              | 受限账户能力                                                                                                                   | 依赖管理员/历史数据处置                                                  |

说明：

- “受限会话”指用户仍能通过密码登录，`/api/auth/login` 返回 `nextAction: 'account_status'`，并创建会话；但 `requireActiveUser` / `requireActiveSession` 会拒绝后续卡包与安全设置请求。
- QQ 一键开通的新账户初始也是 `PendingReview`，创建时写入 `passwordHash` 的无密码标记；审核通过后才可使用账户设置。
- 管理员后台的“待处理用户”统计/列表使用 `PendingReview`、`WaitingServerVerification`、`Rejected`；`CodeRotated` 仍出现在 Dashboard 的待处理数量统计中，但当前用户流程不会写入它。
- 发卡方账户 `ProviderAccount` 使用另一套 `ProviderAccountStatus`，不属于本文档的普通用户状态。

## 3. 受限状态能访问什么

非 `Active` 状态（`PendingReview`、`Rejected`、`WaitingServerVerification`、`Suspended`，以及历史遗留的 `Draft`、`CodeRotated`、`Verified`、`Approved`、`Failed`）只能：

- `POST /api/auth/login`：账号密码正确时返回 `account_status` 并建立受限会话（`Deleted` 除外）。
- `GET /api/auth/session`：读取当前会话与状态。
- `GET /api/auth/account/export`：导出自己的账户数据。
- `POST /api/auth/account/delete`：注销账户；仅 `role = user` 可用，`admin` / `super_admin` 会被拒绝。无密码账户用当前用户名确认。
- `POST /api/auth/account/review/resubmit`：仅 `user` 角色且状态为 `PendingReview` / `Rejected` 时可用。
- `POST /api/auth/logout`：退出登录。
- 登录跳转、QQ 登录回调等未要求 `Active` 的认证流程接口。

以下能力均要求 `Active`，非 `Active` 用户调用会得到 403 或等价拒绝：

- 钱包卡券、领取码领取、操作链接、转赠、争议、额度补充、核销确认等用户业务接口；
- PIN、密码、头像、偏好、设备管理、服务器账号换绑、QQ 绑定解除等账户安全与设置接口；
- 通知接口；
- 外部客户端 `client-session` 校验：只会把 `Active` 用户识别为 `authenticated: true`。

`Deleted` 用户连会话都无法建立，登录直接返回“账户不存在或已经被删除”。

## 4. 角色对应的后台权限

- `admin` / `super_admin` 访问管理员接口的前提是 `status = Active`。未登录返回 401 “请先登录”，已登录但角色不足返回 403 “需要管理员权限”。
- `admin` 登录接口 `/api/auth/admin/login` 还会额外要求账户已设置 PIN；未设置 PIN 时不能通过管理员密码 + PIN 登录。
- `admin` 和 `super_admin` 都可以使用现有的业务管理接口：用户审核/封禁/解封/删除普通用户/重置密码、发卡方审核与处置、模板审核、卡券审核与调整、争议、审计、平台配置等。
- 只有 `super_admin` 可以：
  - 在 `/admin/users` 指定/移除管理员（`POST /api/admin/users/:userId/role`）；
  - 查看其他管理员的个人 Token，或替其他管理员创建/撤销 Token。
- 管理员账号不能被普通用户目录封禁、解封、删除；也不能通过账户页自助注销。管理员 Token 本身不复制权限快照，每次请求都会重新检查 Owner 是否为 `Active` 且角色为 `admin` / `super_admin`。

## 5. 关键流转

```text
注册/管理员审核提交 -> PendingReview
服务器账号注册       -> WaitingServerVerification

PendingReview / Rejected / WaitingServerVerification
  ├─ 管理员通过                 -> Active
  ├─ 管理员拒绝                 -> Rejected
  └─ 用户重新提交审核信息       -> PendingReview

Active
  ├─ 管理员封禁（仅 user）      -> Suspended
  ├─ 本人注销（仅 user）        -> Deleted
  └─ 管理员删除                 -> Deleted

Suspended
  ├─ 管理员解除封禁             -> Active
  └─ 本人注销（仅 user）        -> Deleted

Deleted -> 终态
```

服务器验证码过期或轮换不会改变用户状态；注册流程的用户会保持在 `WaitingServerVerification` / `PendingReview`，直到验证成功或管理员处置。管理员角色调整不会改变用户状态，只改变 `role`；被降级为 `user` 的账号会立即失去管理员接口访问权限，且其个人管理员 Token 也会失效。
