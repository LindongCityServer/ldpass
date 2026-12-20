# 临东通 LD Pass

临东通是一个类 Apple Wallet 体验的卡包管理网站，面向普通用户、卡券提供方和网站管理员。

当前仓库采用 TypeScript monorepo，运行时以 Next.js 为主应用：

- `apps/web`：Next.js Web 应用，同时承接页面和 `/api/*` Route Handler。
- `apps/api`：后端业务模块，由 `apps/web` 的 Next Route Handler 以内嵌 application context 方式调用，不再作为独立 HTTP 服务启动。
- `packages/contracts`：共享事件、DTO、枚举和类型。
- `packages/database`：Prisma schema 与数据库入口。
- `packages/event-bus`：事件总线抽象。
- `packages/ui`：共享前端 UI 与品牌资源约定。

详细产品需求见 `docs/requirements.md`，阶段实现目标见 `docs/implementation-goals.md`，后台入口见 `docs/backoffice-login-guide.md`，用户状态与权限见 `docs/user-status-permissions.md`，管理后台新动态 QQ 私聊提醒见 `docs/admin-activity-notify.md`，QQ 绑定联调说明见 `docs/qq-link-integration.md`，QQ 登录接入说明见 `docs/qq-connect-login.md`，发布运维提醒见 `docs/ops-notify.md`。

[临东营造数字访问凭证接入指南](docs/access-passes.md) 介绍定向发证、设备密钥管理、网关权限映射与本地联调。

## 本地准备

1. 安装 Node.js LTS，保留随 Node.js 安装的 npm 即可。
2. 复制 `.env.example` 为 `.env`，按本地 SQLite 文件路径、域名和密钥配置修改。
3. 执行 `npx --yes pnpm@10.14.0 install`。
4. 执行 `npx --yes pnpm@10.14.0 db:generate` 生成 Prisma Client。
5. 执行 `npx --yes pnpm@10.14.0 db:push` 创建或同步默认 SQLite 数据库；拉取包含 Prisma schema 变更的提交后也需要重新执行。
6. 执行 `npx --yes pnpm@10.14.0 typecheck` 检查类型。

部署说明见 `docs/deployment-windows-bt.md`。
