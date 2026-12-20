import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, '../../..');
const databaseDir = resolve(repoRoot, 'packages/database');
const prismaCli = resolve(databaseDir, 'node_modules/prisma/build/index.js');
const testTempDir = resolve(testDir, '.tmp');
const sqlitePath = join(testTempDir, `ldbuild-e2e-${process.pid}-${Date.now()}.sqlite`);
const LDBUILD_SECRET = 'ldbuild-snapshot-secret-0123456789abcdefghijklmn';
const SNAPSHOT_PATH = '/api/internal/ldbuild/snapshot';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = `file:${sqlitePath.replaceAll('\\', '/')}`;
process.env.SESSION_SECRET = 'ldbuild-e2e-session-secret-0123456789';
process.env.PASSWORD_PEPPER = 'ldbuild-e2e-password-pepper-0123456789';
process.env.PIN_PEPPER = 'ldbuild-e2e-pin-pepper-0123456789';
process.env.PROVIDER_API_KEY_SECRET = 'ldbuild-e2e-provider-key-secret-0123456789';
process.env.WEBHOOK_SECRET_ENCRYPTION_KEY = 'ldbuild-e2e-webhook-secret-0123456789';
process.env.QQ_BOT_LINK_SECRET = 'ldbuild-e2e-bot-secret-0123456789abcdef';
process.env.LDBUILD_MCP_SECRET = LDBUILD_SECRET;
process.env.LDBUILD_MCP_ENABLED = 'true';

const ADMIN_PASSWORD = 'AdminPass12345';
const ADMIN_PIN = '123456';

let prisma;
let handleNextApiRequest;
let shutdownNextApiApplication;
let secretHash;

before(async () => {
  mkdirSync(testTempDir, { recursive: true });
  rmSync(sqlitePath, { force: true });

  execFileSync(process.execPath, [prismaCli, 'db', 'push'], {
    cwd: databaseDir,
    env: process.env,
    stdio: 'inherit',
  });

  const database = await import('@ldpass/database');
  const handlerModule = await import('../dist/next-handler.js');
  const secretHashModule = await import('../dist/shared/auth/secret-hash.service.js');
  prisma = new database.PrismaClient(database.createPrismaClientOptions());
  handleNextApiRequest = handlerModule.handleNextApiRequest;
  shutdownNextApiApplication = handlerModule.shutdownNextApiApplication;
  secretHash = new secretHashModule.SecretHashService();
});

after(async () => {
  await shutdownNextApiApplication?.().catch(() => undefined);
  await prisma?.$disconnect().catch(() => undefined);
  try {
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      rmSync(`${sqlitePath}${suffix}`, { force: true });
    }
  } catch {
    // Windows 下 Prisma 连接关闭可能稍有延迟；.tmp 已加入 gitignore。
  }
});

test('ldbuild 授权、令牌只显示一次、停用与内部快照', async () => {
  const superAdmin = await prisma.user.create({
    data: {
      username: 'ld_super_admin',
      email: 'ld_super_admin@example.test',
      passwordHash: await secretHash.hashSecret(ADMIN_PASSWORD, 'password'),
      pinHash: await secretHash.hashSecret(ADMIN_PIN, 'pin'),
      role: 'super_admin',
      status: 'Active',
    },
  });
  const admin = await prisma.user.create({
    data: { username: 'ld_admin', email: 'ld_admin@example.test', passwordHash: 'hash', role: 'admin', status: 'Active' },
  });
  const builder = await prisma.user.create({
    data: {
      username: 'ld_builder',
      email: 'ld_builder@example.test',
      passwordHash: 'hash',
      role: 'user',
      status: 'Active',
      serverAccountName: 'LDBuilder',
      serverAccountVerified: true,
    },
  });
  const unverified = await prisma.user.create({
    data: {
      username: 'ld_unverified',
      email: 'ld_unverified@example.test',
      passwordHash: 'hash',
      role: 'user',
      status: 'Active',
      serverAccountName: 'LDUnverified',
      serverAccountVerified: false,
    },
  });

  const superCookie = await createSession(superAdmin.id);
  const adminCookie = await createSession(admin.id);
  const builderCookie = await createSession(builder.id);

  // 未登录 → 401
  assert.equal((await callApi(`/api/admin/ldbuild/grants`)).status, 401);

  // admin 授予 reader
  const readerGrant = await callApi(`/api/admin/ldbuild/grants/${builder.id}`, {
    method: 'PUT',
    cookie: adminCookie,
    body: { tier: 'reader', note: 'e2e reader' },
  });
  assert.equal(readerGrant.status, 200, JSON.stringify(readerGrant.body));
  assert.equal(readerGrant.body.item.tier, 'reader');
  assert.equal(readerGrant.body.item.status, 'active');
  assert.equal(
    await prisma.auditLog.count({ where: { eventType: 'ldbuild.grant.created', subjectId: builder.id } }),
    1,
  );

  // 不能自授
  const selfGrant = await callApi(`/api/admin/ldbuild/grants/${admin.id}`, {
    method: 'PUT',
    cookie: adminCookie,
    body: { tier: 'reader' },
  });
  assert.equal(selfGrant.status, 403);

  // admin 不能授予 builder+ 之前先验证：builder 未验证 → 400
  const unverifiedGrant = await callApi(`/api/admin/ldbuild/grants/${unverified.id}`, {
    method: 'PUT',
    cookie: superCookie,
    body: { tier: 'builder', xuid: '1234567890123456' },
  });
  assert.equal(unverifiedGrant.status, 400);

  // builder 缺 XUID → 400
  const missingXuid = await callApi(`/api/admin/ldbuild/grants/${builder.id}`, {
    method: 'PUT',
    cookie: superCookie,
    body: { tier: 'builder' },
  });
  assert.equal(missingXuid.status, 400);

  // operator 需要 super_admin
  const operatorByAdmin = await callApi(`/api/admin/ldbuild/grants/${builder.id}`, {
    method: 'PUT',
    cookie: adminCookie,
    body: { tier: 'operator', xuid: '1234567890123456' },
  });
  assert.equal(operatorByAdmin.status, 403);
  const builderGrant = await callApi(`/api/admin/ldbuild/grants/${builder.id}`, {
    method: 'PUT',
    cookie: superCookie,
    body: { tier: 'builder', xuid: '1234567890123456', note: 'e2e builder' },
  });
  assert.equal(builderGrant.status, 200, JSON.stringify(builderGrant.body));
  assert.equal(builderGrant.body.item.tier, 'builder');
  assert.ok(builderGrant.body.item.xuidVerifiedAt);

  // XUID 唯一
  const builder2 = await prisma.user.create({
    data: {
      username: 'ld_builder2',
      email: 'ld_builder2@example.test',
      passwordHash: 'hash',
      role: 'user',
      status: 'Active',
      serverAccountVerified: true,
    },
  });
  const duplicateXuid = await callApi(`/api/admin/ldbuild/grants/${builder2.id}`, {
    method: 'PUT',
    cookie: superCookie,
    body: { tier: 'builder', xuid: '1234567890123456' },
  });
  assert.equal(duplicateXuid.status, 409);

  // 用户侧：概览 + 签发（明文只出现一次）
  const overview = await callApi('/api/account/ldbuild', { cookie: builderCookie });
  assert.equal(overview.status, 200);
  assert.equal(overview.body.grant.tier, 'builder');
  assert.equal(overview.body.canCreateToken, true);

  const created = await callApi('/api/account/ldbuild/tokens', {
    method: 'POST',
    cookie: builderCookie,
    body: { name: 'codex-laptop' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const token = created.body.token;
  assert.match(token, /^ldp_mcp_v1_[0-9a-f]{8}_[A-Za-z0-9_-]{40,}$/);
  assert.equal(created.body.item.tokenPrefix.startsWith('ldp_mcp_v1_'), true);
  assert.equal(JSON.stringify(created.body.item).includes(token), false);

  const stored = await prisma.ldbuildToken.findMany({ where: { ownerUserId: builder.id } });
  assert.equal(stored.length, 1);
  assert.equal(stored[0].tokenHash, createHash('sha256').update(token, 'utf8').digest('hex'));
  assert.equal(stored[0].tokenHash === token, false);
  assert.equal(stored[0].tokenHash.includes(token.split('_')[4]), false);
  const ttlDays = (stored[0].expiresAt.getTime() - stored[0].createdAt.getTime()) / (24 * 60 * 60 * 1000);
  assert.ok(Math.abs(ttlDays - 90) < 1 / 24, `ttl=${ttlDays}`);

  const overviewAfter = await callApi('/api/account/ldbuild', { cookie: builderCookie });
  assert.equal(JSON.stringify(overviewAfter.body).includes(token), false);

  // 最多 3 枚
  for (const name of ['second', 'third']) {
    const extra = await callApi('/api/account/ldbuild/tokens', {
      method: 'POST',
      cookie: builderCookie,
      body: { name },
    });
    assert.equal(extra.status, 201);
  }
  const fourth = await callApi('/api/account/ldbuild/tokens', {
    method: 'POST',
    cookie: builderCookie,
    body: { name: 'fourth' },
  });
  assert.equal(fourth.status, 400);

  // 吊销第三枚
  const overview3 = await callApi('/api/account/ldbuild', { cookie: builderCookie });
  const third = overview3.body.tokens.find((item) => item.name === 'third');
  const revoked = await callApi(`/api/account/ldbuild/tokens/${third.id}`, {
    method: 'DELETE',
    cookie: builderCookie,
  });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.item.status, 'revoked');
  assert.equal(await prisma.auditLog.count({ where: { eventType: 'ldbuild.token.revoked', subjectId: third.id } }), 1);

  // 管理员列表带有效令牌数
  const list = await callApi('/api/admin/ldbuild/grants', { cookie: adminCookie });
  assert.equal(list.status, 200);
  const builderRow = list.body.items.find((item) => item.userId === builder.id);
  assert.equal(builderRow.activeTokenCount, 2);

  // 内部快照：缺密钥/签名 → 401，正确签名 → 200
  assert.equal((await callApi(SNAPSHOT_PATH)).status, 401);
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString('hex');
  const signature = createHmac('sha256', LDBUILD_SECRET)
    .update(`${ts}\n${nonce}\n${SNAPSHOT_PATH}`)
    .digest('hex');
  const snapshot = await callApi(SNAPSHOT_PATH, {
    headers: {
      authorization: `Bearer ${LDBUILD_SECRET}`,
      'x-ldbuild-timestamp': ts,
      'x-ldbuild-nonce': nonce,
      'x-ldbuild-signature': signature,
    },
  });
  assert.equal(snapshot.status, 200, JSON.stringify(snapshot.body));
  assert.match(snapshot.body.snapshot_id, /^sha256:[0-9a-f]{64}$/);
  const grantRows = snapshot.body.grants;
  assert.equal(grantRows.length, 1);
  const builderSnapshot = grantRows.find((item) => item.user_id === builder.id);
  assert.equal(builderSnapshot.tier, 'builder');
  assert.equal(builderSnapshot.user_status, 'Active');
  assert.equal(builderSnapshot.xuid, '1234567890123456');
  assert.equal(snapshot.body.tokens.length, 2);
  const tokenRow = snapshot.body.tokens.find((item) => item.token_hash === stored[0].tokenHash);
  assert.ok(tokenRow);
  assert.equal(tokenRow.key_id, stored[0].keyId);
  assert.equal(JSON.stringify(snapshot.body).includes(token), false);
  assert.equal(JSON.stringify(snapshot.body).includes('@example.test'), false);

  // nonce 重放 → 401；过期时间戳 → 401
  const replay = await callApi(SNAPSHOT_PATH, {
    headers: {
      authorization: `Bearer ${LDBUILD_SECRET}`,
      'x-ldbuild-timestamp': ts,
      'x-ldbuild-nonce': nonce,
      'x-ldbuild-signature': signature,
    },
  });
  assert.equal(replay.status, 401);
  const oldTs = String(Math.floor(Date.now() / 1000) - 1000);
  const oldNonce = randomBytes(16).toString('hex');
  const oldSignature = createHmac('sha256', LDBUILD_SECRET)
    .update(`${oldTs}\n${oldNonce}\n${SNAPSHOT_PATH}`)
    .digest('hex');
  const oldSnapshot = await callApi(SNAPSHOT_PATH, {
    headers: {
      authorization: `Bearer ${LDBUILD_SECRET}`,
      'x-ldbuild-timestamp': oldTs,
      'x-ldbuild-nonce': oldNonce,
      'x-ldbuild-signature': oldSignature,
    },
  });
  assert.equal(oldSnapshot.status, 401);

  // 停用：授权 suspended + 令牌全部吊销，快照不再下发
  const suspended = await callApi(`/api/admin/ldbuild/grants/${builder.id}`, {
    method: 'DELETE',
    cookie: adminCookie,
  });
  assert.equal(suspended.status, 200);
  assert.equal(suspended.body.item.status, 'suspended');
  assert.equal(await prisma.ldbuildToken.count({ where: { ownerUserId: builder.id, revokedAt: null } }), 0);
  const ts2 = String(Math.floor(Date.now() / 1000));
  const nonce2 = randomBytes(16).toString('hex');
  const signature2 = createHmac('sha256', LDBUILD_SECRET)
    .update(`${ts2}\n${nonce2}\n${SNAPSHOT_PATH}`)
    .digest('hex');
  const afterSuspend = await callApi(SNAPSHOT_PATH, {
    headers: {
      authorization: `Bearer ${LDBUILD_SECRET}`,
      'x-ldbuild-timestamp': ts2,
      'x-ldbuild-nonce': nonce2,
      'x-ldbuild-signature': signature2,
    },
  });
  assert.equal(afterSuspend.status, 200);
  assert.equal(afterSuspend.body.grants.find((item) => item.user_id === builder.id).grant_status, 'suspended');
  assert.equal(afterSuspend.body.tokens.length, 0);

  // 停用后不能再签发
  const afterSuspendCreate = await callApi('/api/account/ldbuild/tokens', {
    method: 'POST',
    cookie: builderCookie,
    body: { name: 'blocked' },
  });
  assert.equal(afterSuspendCreate.status, 403);

  assert.equal(await prisma.auditLog.count({ where: { eventType: 'ldbuild.grant.suspended', subjectId: builder.id } }), 1);
  assert.ok(await prisma.auditLog.count({ where: { eventType: 'ldbuild.token.created' } }) >= 1);
});

test('未配置 LDBUILD_MCP_SECRET 时快照失败关闭（503）', async () => {
  delete process.env.LDBUILD_MCP_SECRET;
  try {
    const ts = String(Math.floor(Date.now() / 1000));
    const response = await callApi(SNAPSHOT_PATH, {
      headers: {
        authorization: 'Bearer anything',
        'x-ldbuild-timestamp': ts,
        'x-ldbuild-nonce': randomBytes(16).toString('hex'),
        'x-ldbuild-signature': '0'.repeat(64),
      },
    });
    assert.equal(response.status, 503);
  } finally {
    process.env.LDBUILD_MCP_SECRET = LDBUILD_SECRET;
  }
});

async function createSession(userId) {
  const token = randomBytes(32).toString('base64url');
  const tokenHash = createHmac('sha256', process.env.SESSION_SECRET)
    .update(token)
    .digest('base64url');

  await prisma.authSession.create({
    data: { userId, tokenHash, expiresAt: new Date(Date.now() + 60 * 60 * 1000) },
  });

  return `ldpass_session=${encodeURIComponent(token)}`;
}

async function callApi(path, options = {}) {
  const method = options.method ?? 'GET';
  const url = new URL(path, 'http://localhost');
  const headers = new Headers(options.headers);

  if (!headers.has('host')) {
    headers.set('host', url.host);
  }
  if (options.cookie) {
    headers.set('cookie', options.cookie);
  }
  let body;
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(options.body);
  }
  const request = new Request(url, { method, headers, ...(body !== undefined ? { body } : {}) });
  const pathSegments = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
  const response = await handleNextApiRequest(request, pathSegments);
  const text = await response.text();

  return {
    status: response.status,
    headers: response.headers,
    body: text ? JSON.parse(text) : null,
  };
}
