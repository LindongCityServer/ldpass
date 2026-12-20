import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, '../../..');
const databaseDir = resolve(repoRoot, 'packages/database');
const prismaCli = resolve(databaseDir, 'node_modules/prisma/build/index.js');
const testTempDir = resolve(testDir, '.tmp');
const sqlitePath = join(testTempDir, `admin-tokens-e2e-${process.pid}-${Date.now()}.sqlite`);

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = `file:${sqlitePath.replaceAll('\\', '/')}`;
process.env.SESSION_SECRET = 'admin-tokens-e2e-session-secret-0123456789';
process.env.PASSWORD_PEPPER = 'admin-tokens-e2e-password-pepper-0123456789';
process.env.PIN_PEPPER = 'admin-tokens-e2e-pin-pepper-0123456789';
process.env.PROVIDER_API_KEY_SECRET = 'admin-tokens-e2e-provider-key-secret-0123456789';
process.env.WEBHOOK_SECRET_ENCRYPTION_KEY = 'admin-tokens-e2e-webhook-secret-0123456789';
process.env.QQ_BOT_LINK_SECRET = 'admin-tokens-e2e-bot-secret-0123456789abcdef';
process.env.LDPASS_LOCAL_DEV_ADMIN_LOGIN = '1';
process.env.LDPASS_LOCAL_ADMIN_TOKEN_VERIFY_BASE_URL = 'http://127.0.0.1:1';
process.env.LDPASS_LOCAL_ADMIN_TOKEN_VERIFY_TIMEOUT_MS = '1000';
delete process.env.LDPASS_ADMIN_API_TOKEN;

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

test('Super Admin 指定/移除管理员、个人 Token 与生产 Token 本机登录', async () => {
  const superAdmin = await prisma.user.create({
    data: {
      username: 'e2e_super_admin',
      email: 'e2e_super_admin@example.test',
      passwordHash: await secretHash.hashSecret(ADMIN_PASSWORD, 'password'),
      pinHash: await secretHash.hashSecret(ADMIN_PIN, 'pin'),
      role: 'super_admin',
      status: 'Active',
    },
  });
  const target = await prisma.user.create({
    data: {
      username: 'e2e_target_user',
      email: 'e2e_target_user@example.test',
      passwordHash: 'test-password-hash',
      role: 'user',
      status: 'Active',
    },
  });
  const superAdminCookie = await createSession(superAdmin.id);

  const promoteResponse = await callApi(`/api/admin/users/${target.id}/role`, {
    method: 'POST',
    cookie: superAdminCookie,
    body: {
      role: 'admin',
      reason: 'e2e promote',
      secondFactor: ADMIN_PIN,
    },
  });
  assert.equal(promoteResponse.status, 201);
  assert.equal(promoteResponse.body.user.role, 'admin');
  assert.equal((await prisma.user.findUnique({ where: { id: target.id } })).role, 'admin');
  assert.equal(
    await prisma.auditLog.count({
      where: { eventType: 'UserRoleChanged', subjectId: target.id },
    }),
    1,
  );

  const targetCookie = await createSession(target.id);
  const createTokenResponse = await callApi('/api/admin/api-tokens', {
    method: 'POST',
    cookie: targetCookie,
    body: { name: 'e2e token', expiresInDays: 30 },
  });
  assert.equal(createTokenResponse.status, 201);
  assert.match(createTokenResponse.body.token, /^ldpass_admin_/);
  assert.equal(createTokenResponse.body.item.ownerUserId, target.id);
  assert.equal(createTokenResponse.body.item.status, 'active');

  const listResponse = await callApi('/api/admin/api-tokens', {
    cookie: targetCookie,
  });
  assert.equal(listResponse.status, 200);
  assert.equal(listResponse.body.items.length, 1);
  assert.equal(listResponse.body.viewer.userId, target.id);
  assert.equal(JSON.stringify(listResponse.body).includes(createTokenResponse.body.token), false);

  const token = createTokenResponse.body.token;
  const byBearer = await callApi('/api/admin/users', {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(byBearer.status, 200);
  const byHeader = await callApi('/api/admin/users', {
    headers: { 'x-ldpass-admin-token': token },
  });
  assert.equal(byHeader.status, 200);

  const secondTokenResponse = await callApi('/api/admin/api-tokens', {
    method: 'POST',
    cookie: targetCookie,
    body: { name: 'e2e revoke token', expiresInDays: 7 },
  });
  assert.equal(secondTokenResponse.status, 201);
  const revokeResponse = await callApi(
    `/api/admin/api-tokens/${secondTokenResponse.body.item.id}`,
    {
      method: 'DELETE',
      cookie: targetCookie,
    },
  );
  assert.equal(revokeResponse.status, 200);
  assert.equal(revokeResponse.body.item.status, 'revoked');
  const revokedUse = await callApi('/api/admin/users', {
    headers: { authorization: `Bearer ${secondTokenResponse.body.token}` },
  });
  assert.equal(revokedUse.status, 401);
  assert.equal(await prisma.auditLog.count({ where: { eventType: 'AdminApiTokenRevoked' } }), 1);

  const localTokenLoginTokenResponse = await callApi('/api/admin/api-tokens', {
    method: 'POST',
    cookie: superAdminCookie,
    body: { name: 'e2e local login', expiresInDays: 7 },
  });
  assert.equal(localTokenLoginTokenResponse.status, 201);
  const localLoginResponse = await callApi('/api/auth/admin/token-login', {
    method: 'POST',
    body: { token: localTokenLoginTokenResponse.body.token },
  });
  assert.equal(localLoginResponse.status, 201);
  assert.equal(localLoginResponse.body.user.id, superAdmin.id);
  assert.match(localLoginResponse.headers.get('set-cookie') ?? '', /ldpass_session=/);

  const demoteResponse = await callApi(`/api/admin/users/${target.id}/role`, {
    method: 'POST',
    cookie: superAdminCookie,
    body: {
      role: 'user',
      reason: 'e2e demote',
      secondFactor: ADMIN_PIN,
    },
  });
  assert.equal(demoteResponse.status, 201);
  assert.equal(demoteResponse.body.user.role, 'user');

  const demotedTokenUse = await callApi('/api/admin/users', {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(demotedTokenUse.status, 403);
  assert.equal(demotedTokenUse.body.message, '该 Token 的所有者已不是有效管理员。');
  const demotedSessionUse = await callApi('/api/admin/users', {
    cookie: targetCookie,
  });
  assert.equal(demotedSessionUse.status, 403);

  const remoteViewer = {
    userId: 'e2e_remote_admin_id',
    username: 'e2e_remote_admin',
    email: 'e2e_remote_admin@example.test',
    role: 'admin',
    serverAccountName: 'E2ERemoteAdmin',
    serverAccountVerified: true,
  };
  const remoteToken = `ldpass_admin_${randomBytes(32).toString('base64url')}`;
  const remoteServer = createServer((request, response) => {
    if (
      request.method === 'GET' &&
      request.url === '/api/admin/api-tokens' &&
      request.headers.authorization === `Bearer ${remoteToken}`
    ) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ items: [], viewer: remoteViewer }));
      return;
    }
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ message: 'invalid token' }));
  });
  await new Promise((resolveListen) => remoteServer.listen(0, '127.0.0.1', resolveListen));
  const remotePort = remoteServer.address().port;
  process.env.LDPASS_LOCAL_ADMIN_TOKEN_VERIFY_BASE_URL = `http://127.0.0.1:${remotePort}`;

  try {
    const remoteLoginResponse = await callApi('/api/auth/admin/token-login', {
      method: 'POST',
      body: { token: remoteToken },
    });
    assert.equal(remoteLoginResponse.status, 201);
    assert.equal(remoteLoginResponse.body.user.id, remoteViewer.userId);
    assert.equal(remoteLoginResponse.body.user.role, 'admin');
    const mirrorUser = await prisma.user.findUnique({
      where: { id: remoteViewer.userId },
    });
    assert.ok(mirrorUser);
    assert.equal(mirrorUser.role, 'admin');
    assert.equal(mirrorUser.serverAccountName, remoteViewer.serverAccountName);
    assert.equal(mirrorUser.passwordHash.startsWith('nopass$'), true);

    const invalidRemoteLogin = await callApi('/api/auth/admin/token-login', {
      method: 'POST',
      body: { token: `ldpass_admin_${randomBytes(32).toString('base64url')}` },
    });
    assert.equal(invalidRemoteLogin.status, 401);
  } finally {
    await new Promise((resolveClose) => remoteServer.close(resolveClose));
  }

  process.env.LDPASS_ADMIN_API_TOKEN = 'e2e-global-admin-token-0123456789abcdef';
  try {
    const globalTokenUse = await callApi('/api/admin/users', {
      headers: {
        authorization: `Bearer ${process.env.LDPASS_ADMIN_API_TOKEN}`,
      },
    });
    assert.equal(globalTokenUse.status, 200);
  } finally {
    delete process.env.LDPASS_ADMIN_API_TOKEN;
  }
});

async function createSession(userId) {
  const token = randomBytes(32).toString('base64url');
  const tokenHash = createHmac('sha256', process.env.SESSION_SECRET)
    .update(token)
    .digest('base64url');

  await prisma.authSession.create({
    data: {
      userId,
      tokenHash,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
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

  const request = new Request(url, {
    method,
    headers,
    ...(body !== undefined ? { body } : {}),
  });
  const pathSegments = url.pathname
    .replace(/^\/api\/?/, '')
    .split('/')
    .filter(Boolean);
  const response = await handleNextApiRequest(request, pathSegments);
  const text = await response.text();

  return {
    status: response.status,
    headers: response.headers,
    body: text ? JSON.parse(text) : null,
  };
}
