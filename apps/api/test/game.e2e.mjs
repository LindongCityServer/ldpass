import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, createHmac } from 'node:crypto';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const contract = process.env.WALLET_CONTRACT || resolve(root, 'apps/api/test/game-contract');
const pairs = JSON.parse(readFileSync(join(contract, 'http-pairs.json'), 'utf8')).examples;
const { client, bridge } = (
  await import(process.env.BRIDGE_MODULE || '../../../../LD-Core/src/ldpass.js')
).default;
const dbDir = join(root, 'packages/database');
const dir = mkdtempSync(join(tmpdir(), 'game-e2e-'));
const origin = 'https://wallet.example.invalid';
const random = () => randomBytes(32).toString('hex');
Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: 'file:' + join(dir, 'test.sqlite').replaceAll('\\', '/'),
  SESSION_SECRET: random(),
  PROVIDER_API_KEY_SECRET: random(),
  PIN_PEPPER: random(),
  PASSWORD_PEPPER: random(),
  WEBHOOK_SECRET_ENCRYPTION_KEY: random(),
  GAME_TICKET_SECRET: random(),
  GAME_WEB_ORIGIN: origin,
  WEB_ORIGIN: origin,
  CHECKPOINT_DISABLE: '1',
  PRISMA_HIDE_UPDATE_MESSAGE: '1',
});
writeFileSync(join(dir, 'test.sqlite'), '', { flag: 'wx' });
execFileSync(process.execPath, [join(dbDir, 'node_modules/prisma/build/index.js'), 'db', 'push'], {
  cwd: dbDir,
  stdio: 'inherit',
});
const database = await import('@ldpass/database');
const { handleNextApiRequest, shutdownNextApiApplication } =
  await import('../dist/next-handler.js');
const db = new database.PrismaClient(database.createPrismaClientOptions());
const key = random();
const mac = (secret, s) => createHmac('sha256', secret).update(s).digest('base64url');
const config = { enabled: true, key, origin };
const X = JSON.parse(pairs.find((v) => v.operationId === 'startBinding').request.rawBody).xuid;
const Y = '9007199254740994';
const trace = [];
async function send(host, path, opts, raw) {
  assert.equal(host, origin);
  const response = await handleNextApiRequest(
    new Request(origin + path, { ...opts, body: raw || undefined }),
    path.slice(5).split('/'),
  );
  const body = await response.json();
  assert.match(response.headers.get('cache-control') || '', /no-store/, JSON.stringify(body));
  if (response.status >= 500) throw Error('unexpected ' + JSON.stringify(body));
  trace.push({ path, status: response.status, body });
  return { status: response.status, body };
}
const active = async (name) => {
  const u = await db.user.create({
    data: {
      username: name,
      email: name + '@example.invalid',
      passwordHash: 'disabled',
      status: 'Active',
    },
  });
  const token = random();
  await db.authSession.create({
    data: {
      userId: u.id,
      tokenHash: mac(process.env.SESSION_SECRET, token),
      expiresAt: new Date(Date.now() + 60000),
    },
  });
  return { ...u, cookie: 'ldpass_session=' + token };
};
function web(ticket, user, op = 'confirm', source = origin) {
  const token = ticket.confirmUrl.split('#')[1].split('.')[1];
  return send(
    origin,
    '/api/wallet/game-links/' + ticket.challengeId + '/' + op,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: source, Cookie: user.cookie },
    },
    JSON.stringify({ token }),
  );
}
async function issue(providerId, userId, benefitType, title) {
  const template = await db.passTemplate.create({
    data: { providerId, category: 'account', benefitType, displayName: title },
  });
  const version = await db.passTemplateVersion.create({
    data: { templateId: template.id, version: 1, title, cardStyle: {}, fields: {}, rules: {} },
  });
  return db.pass.create({
    data: {
      userId,
      providerId,
      templateId: template.id,
      templateVersionId: version.id,
      status: 'Active',
      balanceValue: '10',
      frozenValue: '1',
    },
  });
}
try {
  const a = await active('alpha'),
    b = await active('beta');
  const provider = async (slug) =>
    db.provider.create({ data: { name: slug, slug, status: 'Active' } });
  const { id: providerId } = await provider('test');
  const apiKey = await db.providerApiKey.create({
    data: {
      providerId,
      name: 'test',
      keyPrefix: 'test',
      scopes: ['game:link', 'game:passes', 'game:claim', 'game:use', 'game:orders'],
      tokenHash: mac(process.env.PROVIDER_API_KEY_SECRET, 'provider-api-key:' + key),
    },
  });
  const instance = await db.gameInstance.create({
    data: { providerId, apiKeyId: apiKey.id, name: '本地', enabled: true },
  });
  const api = client(config, send);
  await assert.rejects(api.wallet(X), /NOT_BOUND/);
  const otherKey = random();
  const other = await db.providerApiKey.create({
    data: {
      providerId,
      name: 'other',
      keyPrefix: 'other',
      scopes: ['game:link'],
      tokenHash: mac(process.env.PROVIDER_API_KEY_SECRET, 'provider-api-key:' + otherKey),
    },
  });
  await db.gameInstance.create({
    data: { providerId, apiKeyId: other.id, name: 'B', enabled: true },
  });
  const otherApi = client({ ...config, key: otherKey }, send);
  await assert.rejects(otherApi.wallet(X), /DENIED/);
  assert.equal(trace.at(-1).body.code, 'SCOPE_DENIED');
  await assert.rejects(api.start(Number(X)), /INVALID_RESPONSE/);
  let previous;
  let attempts = 0;
  const retry = client(config, async (...args) => {
    previous = args;
    const result = await send(...args);
    if (!attempts++) throw Error('lost response');
    return result;
  });
  const fixture = client(
    config,
    async (_, path, opts) =>
      pairs.find((p) => p.request.method === opts.method && p.request.path === path).response,
  );
  assert.equal((await fixture.start(X)).xuid, X);
  assert.equal((await fixture.wallet(X)).passes[0].title, '示例卡');
  const badSign = client(config, (host, path, opts, raw) => send(host, path, opts, raw + ' '));
  await assert.rejects(badSign.start(X), /DENIED/);
  assert.equal(trace.at(-1).body.code, 'BAD_SIGNATURE');
  const ticket = await retry.start(X);
  assert.equal(attempts, 2);
  await assert.rejects(otherApi.read(X, ticket.challengeId), /DENIED/);
  assert.equal(trace.at(-1).status, 404);
  const [h, path, options] = previous;
  const ts = options.headers['X-LDPass-Timestamp'];
  const keyId = options.headers['X-LDPass-Idempotency-Key'];
  const changed = JSON.stringify({ xuid: Y });
  const hash = (await import('node:crypto')).createHash('sha256').update(changed).digest('hex');
  const signature =
    'v1=' + mac(key, ['LDPass-OpenAPI-V1', 'POST', path, ts, keyId, hash].join('\n'));
  assert.equal(
    (
      await send(
        h,
        path,
        { ...options, headers: { ...options.headers, 'X-LDPass-Signature': signature } },
        changed,
      )
    ).body.code,
    'KEY_MISMATCH',
  );
  assert.equal(
    (
      await send(
        h,
        path,
        { ...options, headers: { ...options.headers, 'X-LDPass-Timestamp': '1000000000' } },
        changed,
      )
    ).body.code,
    'STALE_TIMESTAMP',
  );
  assert.equal(await db.gameChallenge.count(), 1);
  assert.equal((await api.read(X, ticket.challengeId)).status, 'PENDING');
  assert.equal((await web(ticket, a, 'preview')).body.xuid, X);
  assert.equal((await web(ticket, a, 'confirm', 'https://other.invalid')).status, 403);
  assert.equal((await web(ticket, { cookie: '' })).status, 401);
  assert.equal((await web(ticket, a)).body.status, 'BOUND');
  assert.equal((await web(ticket, b)).body.code, 'ALREADY_USED');
  const bound = await api.read(X, ticket.challengeId);
  assert.equal(bound.status, 'BOUND');
  assert.equal((await web(await api.start(Y), a)).body.code, 'ALREADY_BOUND');
  assert.equal((await web(await api.start(X), b)).body.code, 'ALREADY_BOUND');
  const y = await api.start(Y);
  assert.equal((await web(y, b)).status, 200);
  await issue(providerId, a.id, 'points', '示例卡');
  await issue(providerId, a.id, 'access', 'hidden');
  await issue((await provider('other')).id, a.id, 'points', 'other provider');
  await issue(providerId, b.id, 'points', 'beta');
  await db.providerApiKey.update({
    where: { id: other.id },
    data: { scopes: ['game:link', 'game:passes'] },
  });
  await assert.rejects(otherApi.wallet(X), /NOT_BOUND/);
  const wallet = await api.wallet(X, bound.bindingId);
  const sample = pairs.find((p) => p.operationId === 'readWallet' && !p.rejectResponse).response
    .body;
  assert.deepEqual(wallet, {
    ...sample,
    bindingId: bound.bindingId,
    passes: [{ ...sample.passes[0], passId: wallet.passes[0].passId }],
  });
  assert.equal((await api.wallet(Y)).passes[0].title, 'beta');
  const templateId = (await db.pass.findUniqueOrThrow({ where: { id: wallet.passes[0].passId } }))
    .templateId;
  const setup = async (templateId, grantValue, useValue) => {
    const v = await db.passTemplateVersion.findFirstOrThrow({ where: { templateId } });
    await db.passTemplateVersion.update({ where: { id: v.id }, data: { status: 'Approved' } });
    await db.passTemplate.update({
      where: { id: templateId },
      data: { status: 'Active', activeVersionId: v.id },
    });
    await db.gameOffer.create({
      data: { instanceId: instance.id, templateId, grantValue, useValue },
    });
  };
  await setup(templateId, null, '2');
  const fresh = await db.passTemplate.create({
    data: { providerId, category: 'account', benefitType: 'points', displayName: '领取测试' },
  });
  await db.passTemplateVersion.create({
    data: {
      templateId: fresh.id,
      version: 1,
      title: '领取测试',
      cardStyle: {},
      fields: {},
      rules: {},
    },
  });
  await setup(fresh.id, '5', null);
  const { SecretHashService } = await import('../dist/shared/auth/secret-hash.service.js');
  await db.user.update({
    where: { id: a.id },
    data: { pinHash: await new SecretHashService().hashSecret('654321', 'pin') },
  });
  const act = async (url, action, user = a, pin = '654321') => {
    const [id, token] = url.split('#')[1].split('.');
    return send(
      origin,
      '/api/wallet/game-operations/' + id,
      {
        method: 'POST',
        headers: { Cookie: user.cookie, Origin: origin, 'Content-Type': 'application/json' },
      },
      JSON.stringify({ token, action, pin }),
    );
  };
  const base = { xuid: X, bindingId: bound.bindingId };
  const claim = await api.create({ ...base, templateId: fresh.id }, random());
  assert.equal((await act(claim.claimUrl, 'confirm', b)).status, 404);
  assert.equal((await act(claim.claimUrl, 'preview')).body.value, '5');
  for (let j = 0; j < 2; j++)
    assert.equal((await act(claim.claimUrl, 'confirm')).body.status, 'SUCCEEDED');
  assert.equal((await api.wallet(X)).passes.length, 2);
  const order = () => ({
    ...base,
    externalOrderId: crypto.randomUUID(),
    targetPassId: wallet.passes[0].passId,
    requestedValue: '2',
  });
  const body = order(),
    intent = { body, key: random() };
  const created = await api.create(body, intent.key);
  assert.deepEqual(await api.create(body, random()), created);
  await assert.rejects(api.create({ ...body, requestedValue: '3' }, random()), /DENIED/);
  assert.equal((await api.lookup(intent)).status, 'PENDING');
  assert.equal((await act(created.confirmUrl, 'confirm', b)).status, 404);
  assert.equal((await act(created.confirmUrl, 'confirm', a, '000000')).status, 401);
  assert.equal((await act(created.confirmUrl, 'preview')).body.value, '2');
  for (let j = 0; j < 2; j++)
    assert.equal((await act(created.confirmUrl, 'confirm')).body.status, 'SUCCEEDED');
  const paid = await api.lookup(intent);
  assert.equal(paid.status, 'SUCCEEDED');
  const { diskJournal } = (await import('../../../../LD-Core/src/ldpass.js')).default;
  const state = mkdtempSync(join(tmpdir(), 'bridge-test-'));
  diskJournal(state).save(X, intent);
  const recovered = [];
  await bridge({ ...api, offer: {} }, diskJournal(state)).open({
    xuid: X,
    sendSimpleForm: (...args) => recovered.push(args),
  });
  assert.match(recovered[0][1], /核销成功/);
  assert.equal(diskJournal(state).get(X), null);
  const receipt = join(state, 'order-' + body.externalOrderId + '.json');
  assert.equal(
    JSON.parse(readFileSync(receipt)).result.redemptionRequestId,
    paid.redemptionRequestId,
  );
  unlinkSync(receipt);
  rmdirSync(state);
  for (const end of ['EXPIRED', 'CANCELLED']) {
    const next = order(),
      r = await api.create(next, random());
    if (end === 'EXPIRED')
      await db.gameOperation.update({
        where: { id: r.actionLinkId },
        data: { expiresAt: new Date(0) },
      });
    else await act(r.confirmUrl, 'cancel');
    assert.equal((await api.lookup({ body: next })).status, end);
    assert.equal((await act(r.confirmUrl, 'confirm')).body.status, end);
  }
  assert.equal(await db.ledgerEntry.count({ where: { reason: 'use' } }), 1);
  assert.equal(
    (await db.pass.findUniqueOrThrow({ where: { id: body.targetPassId } })).balanceValue.toString(),
    '8',
  );
  const blocked = order(),
    blockedLink = await api.create(blocked, random());
  await db.pass.update({ where: { id: body.targetPassId }, data: { frozenValue: '8' } });
  assert.equal((await act(blockedLink.confirmUrl, 'confirm')).body.status, 'FAILED');
  assert.equal((await api.lookup({ body: blocked })).status, 'FAILED');
  assert.equal(await db.ledgerEntry.count({ where: { reason: 'use' } }), 1);
  // Simulate the authoritative outcome of an external reversal, not a refund test.
  await db.redemptionRequest.update({
    where: { id: paid.redemptionRequestId },
    data: { status: 'Reversed' },
  });
  assert.equal((await api.lookup(intent)).status, 'REVERSED');
  const bad = pairs.find((p) => p.rejectResponse && p.operationId === 'readWallet');
  await assert.rejects(client(config, async () => bad.response).wallet(X), /INVALID_RESPONSE/);
  const expired = await api.start('123456789');
  await db.gameChallenge.update({
    where: { id: expired.challengeId },
    data: { expiresAt: new Date(0) },
  });
  assert.equal((await web(expired, a)).status, 410);
  assert.equal((await api.read('123456789', expired.challengeId)).status, 'EXPIRED');
  await db.user.update({ where: { id: a.id }, data: { status: 'Suspended' } });
  await assert.rejects(api.wallet(X), /DENIED/);
  const postRevoke = (u) =>
    send(
      origin,
      '/api/wallet/game-links/' + yBinding + '/revoke',
      {
        method: 'POST',
        headers: { Cookie: u.cookie, Origin: origin, 'Content-Type': 'application/json' },
      },
      '{}',
    );
  const yBinding = (await api.read(Y, y.challengeId)).bindingId;
  const list = await send(origin, '/api/wallet/game-links', {
    method: 'GET',
    headers: { Cookie: b.cookie },
  });
  assert.deepEqual(list.body, [{ bindingId: yBinding, xuid: Y, instanceName: '本地' }]);
  const third = await active('third');
  assert.equal((await postRevoke(third)).status, 404);
  const outstanding = await api.start(Y);
  assert.equal((await postRevoke(b)).status, 200);
  assert.equal((await api.read(Y, y.challengeId)).status, 'REVOKED');
  assert.equal((await web(outstanding, third)).status, 410);
  await assert.rejects(api.wallet(Y), /NOT_BOUND/);
  const again = await api.start(Y);
  assert.notEqual((await web(again, b)).body.bindingId, yBinding);
  await assert.rejects(api.wallet(Y, yBinding), /INVALID_RESPONSE/);
  await db.gameInstance.update({ where: { id: instance.id }, data: { enabled: false } });
  await assert.rejects(api.wallet(Y), /DENIED/);
  const forms = [],
    player = { xuid: X, sendSimpleForm: (...v) => forms.push(v) };
  const pending = [];
  const ui = bridge({ wallet: () => new Promise((resolve) => pending.push(resolve)) });
  const first = ui.open(player),
    second = ui.open(player);
  pending[1](wallet);
  await second;
  pending[0](wallet);
  await first;
  assert.equal(forms.length, 1);
  assert.match(forms[0][1], /示例卡/);
  const leaving = ui.open(player);
  ui.leave(player);
  pending[2](wallet);
  await leaving;
  assert.equal(forms.length, 1);
  if (process.env.GAME_TRACE) writeFileSync(process.env.GAME_TRACE, JSON.stringify(trace));
  console.log(
    'PASS bridge -> API -> isolated Prisma SQLite;',
    trace.length,
    'HTTP exchanges, replay, ownership, revocation gates, stale UI',
  );
} finally {
  await shutdownNextApiApplication();
  await db.$disconnect();
  for (const name of ['test.sqlite', 'test.sqlite-wal', 'test.sqlite-shm', 'test.sqlite-journal']) {
    try {
      unlinkSync(join(dir, name));
    } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'EBUSY') throw e;
    }
  }
  try {
    rmdirSync(dir);
  } catch (e) {
    if (e.code !== 'ENOTEMPTY') throw e;
  }
}
