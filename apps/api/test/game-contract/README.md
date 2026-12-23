# 游戏卡包一期离线验证

将同一开发分支的 LD-Core 和 ldpass 并列检出。准备锁定依赖，生成 Prisma Client 并构建 API 后，从 ldpass 根目录执行 node apps/api/test/game.e2e.mjs。测试仅使用临时 SQLite 和进程内请求。http-pairs.json 仅包含合成样例。配套桥插件使用 LD-Core/src/ldpass.js。成功核销只记录待履约状态，未包含实际游戏发放。