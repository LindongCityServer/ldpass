import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const testDir = dirname(fileURLToPath(import.meta.url));
const databaseDir = resolve(testDir, '../../../packages/database');
const prismaCli = resolve(databaseDir, 'node_modules/prisma/build/index.js');
const tempDir = join(testDir, '.tmp');
const sqlitePath = join(tempDir, `access-e2e-${randomUUID()}.sqlite`);
const day = 86_400_000;
const secret = () => randomBytes(32).toString('base64url');
const serviceSecret = secret();
const keyInput = { name: '工作电脑', expiresInDays: 30, readOnly: false };

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: `file:${sqlitePath.replaceAll('\\', '/')}`,
  SESSION_SECRET: secret(),
  PASSWORD_PEPPER: secret(),
  PIN_PEPPER: secret(),
  PROVIDER_API_KEY_SECRET: secret(),
  WEBHOOK_SECRET_ENCRYPTION_KEY: secret(),
  QQ_BOT_LINK_SECRET: secret(),
  LDPASS_ACCESS_SECRET: serviceSecret,
  LDPASS_ACCESS_SECRET_PREVIOUS: '',
});

let prisma;
let handleNextApiRequest;
let shutdownNextApiApplication;

before(async () => {
  mkdirSync(tempDir, { recursive: true });
  const schemaFixture = process.env.LDPASS_TEST_SCHEMA_FIXTURE;
  if (schemaFixture) {
    // Windows 受限环境无法启动 Prisma schema engine。仅从同一版测试库复用 DDL。
    if (!/^gateway-\d+-\d+$/.test(schemaFixture)) throw new Error('请指定临时联调库目录名。');
    const { DatabaseSync } = await import('node:sqlite');
    const source = new DatabaseSync(join(tempDir, schemaFixture, 'test.sqlite'), { readOnly: true });
    const target = new DatabaseSync(sqlitePath);
    try {
      const definitions = source.prepare(`
        SELECT sql FROM sqlite_schema WHERE type IN ('table', 'index')
        AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY type DESC, rowid
      `).all();
      for (const { sql } of definitions) target.exec(sql);
      assert.equal(target.prepare('SELECT COUNT(*) AS n FROM User').get().n, 0);
    } finally {
      source.close();
      target.close();
    }
  } else {
    execFileSync(process.execPath, [prismaCli, 'db', 'push'], {
      cwd: databaseDir,
      env: process.env,
      stdio: 'inherit',
    });
  }
  const database = await import('@ldpass/database');
  ({ handleNextApiRequest, shutdownNextApiApplication } = await import('../dist/next-handler.js'));
  prisma = new database.PrismaClient(database.createPrismaClientOptions());
});

after(async () => {
  await shutdownNextApiApplication?.().catch(() => undefined);
  await prisma?.$disconnect().catch(() => undefined);
  try {
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      rmSync(`${sqlitePath}${suffix}`, { force: true });
    }
  } catch {
    // Windows 下关闭 SQLite 句柄可能稍有延迟，残留文件只在 .tmp 内。
  }
});

async function callApi(path, { cookie, bearer, body, method = body === undefined ? 'GET' : 'POST' } = {}) {
  const url = new URL(path, 'http://localhost');
  const headers = new Headers({ host: url.host });
  if (cookie) headers.set('cookie', cookie);
  if (bearer) headers.set('authorization', `Bearer ${bearer}`);
  if (body !== undefined) headers.set('content-type', 'application/json');
  const request = new Request(url, { method, headers, body: JSON.stringify(body) });
  const response = await handleNextApiRequest(request, url.pathname.split('/').slice(2));
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
}

function expectStatus(response, expected) {
  assert.equal(response.status, expected, response.body?.message?.toString());
  return response.body;
}

async function session(id, provider = false) {
  const token = secret();
  const tokenHash = createHmac('sha256', process.env.SESSION_SECRET)
    .update(provider ? `provider:${token}` : token)
    .digest('base64url');
  const data = { tokenHash, expiresAt: new Date(Date.now() + 3_600_000) };
  if (provider) {
    await prisma.providerAuthSession.create({ data: { ...data, providerAccountId: id } });
    return `ldpass_provider_session=${token}`;
  }
  await prisma.authSession.create({ data: { ...data, userId: id } });
  return `ldpass_session=${token}`;
}

async function createUser(role = 'user') {
  const username = `ac_${randomBytes(6).toString('hex')}`;
  const user = await prisma.user.create({
    data: {
      username, email: `${username}@example.test`, passwordHash: 'test-password-hash', role,
      status: 'Active', serverAccountVerified: true, serverAccountName: username,
    },
  });
  return { ...user, cookie: await session(user.id) };
}

async function fixture({ ordinary = false, expiresAt = null, issueOnly = false } = {}) {
  const owner = await createUser();
  const provider = await prisma.provider.create({
    data: { name: '通行证测试', slug: `ac-${randomUUID()}`, status: 'Active' },
  });
  const template = await prisma.passTemplate.create({
    data: {
      providerId: provider.id, status: 'Active', displayName: '测试卡',
      category: ordinary ? 'account' : 'identity_key', benefitType: ordinary ? 'amount' : 'access',
    },
  });
  const version = await prisma.passTemplateVersion.create({
    data: {
      templateId: template.id, version: 1, status: 'Approved', title: '测试卡', cardStyle: {}, fields: {},
      rules: { requireServerVerifiedUser: true, transferable: false, shareable: false },
    },
  });
  await prisma.passTemplate.update({ where: { id: template.id }, data: { activeVersionId: version.id } });
  const ids = { userId: owner.id, templateId: template.id, providerId: provider.id, templateVersionId: version.id };
  if (issueOnly) return { owner, ...ids };
  const pass = await prisma.pass.create({ data: { ...ids, status: 'Active', addedAt: new Date(), expiresAt } });
  return { owner, ...ids, passId: pass.id, path: `/api/wallet/passes/${pass.id}/access-keys` };
}

async function createKey(f, input = {}) {
  const response = await callApi(f.path, { cookie: f.owner.cookie, body: { ...keyInput, ...input } });
  const result = expectStatus(response, 201);
  assert.match(result.token, /^ldp_access_v1_[A-Za-z0-9_-]{43}$/);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  return result;
}

async function introspect(token, bearer = serviceSecret) {
  const response = await callApi('/api/internal/access/introspect', { bearer, body: { token } });
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  return expectStatus(response, 200);
}

async function statuses(keyIds) {
  const response = await callApi('/api/internal/access/status', { bearer: serviceSecret, body: { keyIds } });
  return expectStatus(response, 200).results;
}

for (const issuer of ['provider', 'admin']) {
  test(`${issuer} 定向发证：拒绝无领取人或有余额的请求，仅指定用户可领取并签发密钥`, async () => {
    const other = await createUser();
    let owner, path, cookie, input;
    if (issuer === 'provider') {
      const f = await fixture({ issueOnly: true });
      owner = f.owner;
      const account = await prisma.providerAccount.create({
        data: {
          providerId: f.providerId, email: 'issuer@example.test', displayName: '发证人',
          passwordHash: 'test-password-hash', status: 'Active',
        },
      });
      cookie = await session(account.id, true);
      path = '/api/provider/issuing/add-pass-tokens';
      input = { templateId: f.templateId };
    } else {
      owner = await createUser();
      cookie = (await createUser('super_admin')).cookie;
      path = '/api/admin/add-pass-tokens';
      input = {
        providerName: '管理员发证', providerSlug: 'access-admin', category: 'identity_key',
        benefitType: 'access', displayName: '通行证', title: '定向发放', requireServerVerifiedUser: true,
      };
    }
    const body = { ...input, initialValue: '0', passExpiresInDays: 7 };
    expectStatus(await callApi(path, { cookie, body }), 400);
    body.recipientUsername = owner.username;
    expectStatus(await callApi(path, { cookie, body: { ...body, initialValue: '1' } }), 400);
    const { claimCode } = expectStatus(await callApi(path, { cookie, body }), 201);
    assert.ok(claimCode);
    const claim = (user) => callApi('/api/wallet/add-tokens/claim', { cookie: user.cookie, body: { claimCode } });
    const denied = await claim(other);
    assert.ok([400, 403, 404].includes(denied.status), `非指定用户领取返回 ${denied.status}`);
    const { pass } = expectStatus(await claim(owner), 201);
    assert.equal(pass.status, 'Active');
    assert.equal(pass.benefitType, 'access');
    assert.equal(pass.balanceValue, '0');
    const { token } = await createKey({ owner, path: `/api/wallet/passes/${pass.id}/access-keys` });
    const assertion = await introspect(token);
    assert.equal(assertion.userId, owner.id);
    assert.equal(assertion.passId, pass.id);
  });
}

test('动态选卡：通行证不列入候选，直接提交也拒绝，正常卡仍可选', async () => {
  const f = await fixture();
  const { cookie } = f.owner;
  // 模拟迁移数据中残留余额，验证资格由权益类型决定，而非依赖余额恰好为零。
  await prisma.pass.update({ where: { id: f.passId }, data: { balanceValue: '5' } });
  const ordinary = await prisma.passTemplate.create({
    data: { providerId: f.providerId, status: 'Active', displayName: '普通卡', category: 'account', benefitType: 'amount' },
  });
  const version = await prisma.passTemplateVersion.create({
    data: { templateId: ordinary.id, version: 1, status: 'Approved', title: '普通卡', cardStyle: {}, fields: {}, rules: {} },
  });
  const ordinaryPass = await prisma.pass.create({
    data: { userId: f.userId, providerId: f.providerId, templateId: ordinary.id, templateVersionId: version.id, status: 'Active', balanceValue: '5' },
  });
  const issuer = await prisma.providerAccount.create({
    data: { providerId: f.providerId, email: 'select@example.test', displayName: '选卡测试', passwordHash: 'fixture', status: 'Active' },
  });
  const providerCookie = await session(issuer.id, true);
  for (const verificationMethod of ['pin', 'server_account']) {
    const { actionLink } = expectStatus(await callApi('/api/provider/action-links', {
      cookie: providerCookie,
      body: { kind: 'use', selectionScope: 'same_provider', requestedValue: '1', verificationMethod },
    }), 201);
    const { token } = actionLink;
    const preview = expectStatus(await callApi(`/api/wallet/action-links/preview?token=${encodeURIComponent(token)}`, { cookie }), 200);
    assert.deepEqual(preview.selectablePasses.map((pass) => pass.id), [ordinaryPass.id]);
    const usePin = verificationMethod === 'pin';
    const route = usePin ? 'confirm-pin' : 'server-redemption/start';
    expectStatus(await callApi(`/api/wallet/action-links/${route}`, {
      cookie, body: { token, targetPassId: f.passId, ...(usePin ? { pin: '123456' } : {}) },
    }), 403);
    const link = await prisma.walletActionLink.findUniqueOrThrow({ where: { id: actionLink.id } });
    assert.equal(link.targetPassId, null);
    assert.equal(link.status, 'Active');
  }
  assert.equal(await prisma.redemptionRequest.count({ where: { passId: f.passId } }), 0);
});

test('钱包拒绝未登录、跨用户、普通卡及无效参数，错误操作不影响已有密钥', async () => {
  const f = await fixture();
  const other = await createUser();
  const { key, token } = await createKey(f);
  for (const [cookie, expected] of [[undefined, 401], [other.cookie, 404]]) {
    expectStatus(await callApi(f.path, { cookie }), expected);
    expectStatus(await callApi(f.path, { cookie, body: keyInput }), expected);
    expectStatus(await callApi(`${f.path}/${key.id}/revoke`, { cookie, method: 'POST' }), expected);
  }
  const ordinary = await fixture({ ordinary: true });
  expectStatus(await callApi(ordinary.path, { cookie: ordinary.owner.cookie, body: keyInput }), 403);
  for (const invalid of [
    { name: '   ' }, { name: 'a'.repeat(49) }, { name: 123 }, { expiresInDays: 0 },
    { expiresInDays: 8 }, { expiresInDays: 181 }, { readOnly: 'false' },
  ]) {
    expectStatus(await callApi(f.path, { cookie: f.owner.cookie, body: { ...keyInput, ...invalid } }), 400);
  }
  assert.equal(await prisma.accessKey.count({ where: { passId: f.passId } }), 1);
  assert.equal((await introspect(token)).active, true);
});

test('明文仅在创建时返回，列表和撤销不泄露摘要或内省字段；只撤销指定设备', async () => {
  const f = await fixture();
  const cookie = f.owner.cookie;
  const first = await createKey(f, { readOnly: true });
  const second = await createKey(f, { name: '手机' });
  assert.notEqual(first.token, second.token);
  const stored = await prisma.accessKey.findUniqueOrThrow({ where: { id: first.key.id } });
  assert.ok(stored.tokenHash);
  assert.equal(JSON.stringify(stored).includes(first.token), false);
  const assertPublic = (value) => {
    const text = JSON.stringify(value);
    assert.doesNotMatch(text, /"(?:token|secret|hash|tokenHash|userId|providerId|templateId|serverAccountVerified)":/i);
    for (const sensitive of [first.token, second.token, stored.tokenHash, serviceSecret]) {
      assert.equal(text.includes(sensitive), false);
    }
  };
  const { token, ...publicResult } = first;
  assertPublic(publicResult);
  const list = await callApi(f.path, { cookie });
  assert.match(list.headers.get('cache-control') ?? '', /no-store/);
  const listed = expectStatus(list, 200);
  assertPublic(listed);
  assert.equal(listed.keys.length, 2);
  assert.deepEqual(listed.keys.find((item) => item.id === first.key.id), first.key);
  assert.equal(first.key.readOnly, true);
  assert.equal(second.key.readOnly, false);
  const expected = {
    active: true, keyId: first.key.id, userId: f.userId, passId: f.passId, providerId: f.providerId,
    templateId: f.templateId, serverAccountVerified: true, readOnly: true, expiresAt: first.key.expiresAt,
  };
  assert.deepEqual(await introspect(token), expected);
  const writable = await introspect(second.token);
  assert.deepEqual(writable, { ...expected, keyId: second.key.id, readOnly: false, expiresAt: second.key.expiresAt });
  const revoked = await callApi(`${f.path}/${first.key.id}/revoke`, { cookie, method: 'POST' });
  assertPublic(expectStatus(revoked, 201));
  assertPublic(expectStatus(await callApi(f.path, { cookie }), 200));
  const inactive = { active: false, keyId: first.key.id };
  assert.deepEqual(await introspect(token), inactive);
  assert.deepEqual(await introspect(second.token), writable);
  const unknown = randomUUID();
  assert.deepEqual(await statuses([second.key.id, unknown, first.key.id]), [writable, { active: false, keyId: unknown }, inactive]);
  const audit = await prisma.auditLog.findMany({ where: { subjectId: first.key.id } });
  assert.equal(JSON.stringify(audit).includes(token), false);
});

test('每张通行证最多五把有效密钥，并发争夺最后一个名额，撤销和到期释放名额', async () => {
  const f = await fixture();
  const cookie = f.owner.cookie;
  const created = [];
  for (const expiresInDays of [7, 30, 90, 180]) {
    const start = Date.now();
    const { key } = await createKey(f, { name: `设备-${expiresInDays}`, expiresInDays });
    const issuedAt = Date.parse(key.expiresAt) - day * expiresInDays;
    assert.ok(issuedAt >= start && issuedAt <= Date.now());
    created.push(key);
  }
  const attempts = await Promise.all([1, 2, 3].map((n) =>
    callApi(f.path, { cookie, body: { ...keyInput, name: `并发-${n}` } }),
  ));
  assert.deepEqual(attempts.map((r) => r.status).sort(), [201, 409, 409]);
  expectStatus(await callApi(f.path, { cookie, body: keyInput }), 409);
  assert.equal(await prisma.accessKey.count({ where: { passId: f.passId } }), 5);
  expectStatus(await callApi(`${f.path}/${created[0].id}/revoke`, { cookie, method: 'POST' }), 201);
  const replacement = await createKey(f, { name: '替换设备' });
  await prisma.accessKey.update({ where: { id: replacement.key.id }, data: { expiresAt: new Date(Date.now() - day) } });
  assert.equal((await introspect(replacement.token)).active, false);
  await createKey(f, { name: '到期替换' });
  expectStatus(await callApi(f.path, { cookie, body: keyInput }), 409);
});

test('有效期取卡和密钥中较早者；卡缩短后即时生效，延长不使旧密钥延期', async () => {
  const expiresAt = new Date(Date.now() + 10 * day);
  const f = await fixture({ expiresAt });
  const { key, token } = await createKey(f);
  assert.equal(key.expiresAt, expiresAt.toISOString());
  const shorter = new Date(Date.now() + day);
  await prisma.pass.update({ where: { id: f.passId }, data: { expiresAt: shorter } });
  assert.equal((await introspect(token)).expiresAt, shorter.toISOString());
  assert.equal((await statuses([key.id]))[0].expiresAt, shorter.toISOString());
  await prisma.pass.update({ where: { id: f.passId }, data: { expiresAt: new Date(Date.now() + 60 * day) } });
  assert.equal((await introspect(token)).expiresAt, key.expiresAt);
});

for (const [label, model, idField, invalid, restored] of [
  ['暂停', 'pass', 'passId', { status: 'Frozen' }, { status: 'Active' }],
  ['过期状态', 'pass', 'passId', { status: 'Expired' }, { status: 'Active' }],
  ['到期时间已过', 'pass', 'passId', { expiresAt: new Date(Date.now() - day) }, { expiresAt: null }],
  ['归档状态', 'pass', 'passId', { status: 'Archived' }, { status: 'Active' }],
  ['钱包归档', 'pass', 'passId', { archivedAt: new Date() }, { archivedAt: null }],
  ['账号封禁', 'user', 'userId', { status: 'Suspended' }, { status: 'Active' }],
  ['账号失去验证', 'user', 'userId', { serverAccountVerified: false }, { serverAccountVerified: true }],
  ['发卡方冻结', 'provider', 'providerId', { status: 'Suspended' }, { status: 'Active' }],
  ['模板停用', 'passTemplate', 'templateId', { status: 'Suspended' }, { status: 'Active' }],
  ['版本失去审批', 'passTemplateVersion', 'templateVersionId', { status: 'Suspended' }, { status: 'Approved' }],
]) {
  test(`${label}：内省和批量查询均失效，恢复资格后旧密钥不复活`, async () => {
    const f = await fixture();
    const a = await createKey(f);
    const b = await createKey(f, { name: '另一设备' });
    assert.equal((await introspect(a.token)).active, true);
    assert.equal((await statuses([b.key.id]))[0].active, true);
    const where = { id: f[idField] };
    await prisma[model].update({ where, data: invalid });
    assert.deepEqual(await introspect(a.token), { active: false, keyId: a.key.id });
    assert.deepEqual(await statuses([b.key.id]), [{ active: false, keyId: b.key.id }]);
    const denied = await callApi(f.path, { cookie: f.owner.cookie, body: keyInput });
    assert.ok([401, 403, 404].includes(denied.status), `${label}时签发返回 ${denied.status}`);
    await prisma[model].update({ where, data: restored });
    assert.equal((await introspect(a.token)).active, false);
    assert.equal((await introspect(b.token)).active, false);
    const replacement = await createKey({ ...f, owner: { cookie: await session(f.userId) } });
    assert.equal((await introspect(replacement.token)).active, true);
  });
}

test('内部接口只接受独立服务密钥，支持轮换窗口；浏览器会话不能读取内省数据', async () => {
  const f = await fixture();
  const { token, key } = await createKey(f);
  const endpoints = [['introspect', { token }], ['status', { keyIds: [key.id] }]];
  const checkBoth = async (bearer, expected) => {
    for (const [route, body] of endpoints) {
      const result = await callApi(`/api/internal/access/${route}`, { cookie: f.owner.cookie, bearer, body });
      const data = expectStatus(result, expected);
      if (expected === 200) {
        assert.equal((route === 'status' ? data.results[0] : data).active, true);
      } else {
        assert.doesNotMatch(JSON.stringify(data), /"(?:active|results|userId|keyId|passId|serverAccountVerified)":/);
        assert.equal(JSON.stringify(data).includes(token), false);
      }
    }
  };
  await checkBoth(undefined, 401);
  await checkBoth(secret(), 401);
  await checkBoth(token, 401);
  await checkBoth(process.env.SESSION_SECRET, 401);
  try {
    delete process.env.LDPASS_ACCESS_SECRET;
    await checkBoth(serviceSecret, 503);
    process.env.LDPASS_ACCESS_SECRET = process.env.SESSION_SECRET;
    await checkBoth(process.env.SESSION_SECRET, 503);
    process.env.LDPASS_ACCESS_SECRET = 'too-short';
    await checkBoth('too-short', 503);
    const next = secret();
    process.env.LDPASS_ACCESS_SECRET = next;
    process.env.LDPASS_ACCESS_SECRET_PREVIOUS = serviceSecret;
    await checkBoth(serviceSecret, 200);
    await checkBoth(next, 200);
    delete process.env.LDPASS_ACCESS_SECRET_PREVIOUS;
    await checkBoth(serviceSecret, 401);
    await checkBoth(next, 200);
  } finally {
    process.env.LDPASS_ACCESS_SECRET = serviceSecret;
    process.env.LDPASS_ACCESS_SECRET_PREVIOUS = '';
  }
  assert.deepEqual(await introspect('invalid'), { active: false });
  assert.deepEqual(await introspect(`ldp_access_v1_${secret()}`), { active: false });
  for (const keyIds of [[], ['invalid'], Array.from({ length: 101 }, () => randomUUID())]) {
    expectStatus(await callApi('/api/internal/access/status', { bearer: serviceSecret, body: { keyIds } }), 400);
  }
});
