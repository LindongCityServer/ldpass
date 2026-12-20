import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { InMemoryEventBus } from '@ldpass/event-bus';

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, '../../..');
const databaseDir = resolve(repoRoot, 'packages/database');
const prismaCli = resolve(databaseDir, 'node_modules/prisma/build/index.js');
const testTempDir = resolve(testDir, '.tmp');
const sqlitePath = join(testTempDir, `admin-activity-e2e-${process.pid}-${Date.now()}.sqlite`);
const token = 'admin-activity-e2e-token-0123456789abcdef';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = `file:${sqlitePath.replaceAll('\\', '/')}`;
process.env.SESSION_SECRET = 'admin-activity-e2e-session-secret-0123456789';
process.env.PASSWORD_PEPPER = 'admin-activity-e2e-password-pepper-0123456789';
process.env.PIN_PEPPER = 'admin-activity-e2e-pin-pepper-0123456789';
process.env.PROVIDER_API_KEY_SECRET = 'admin-activity-e2e-provider-key-secret-0123456789';
process.env.WEBHOOK_SECRET_ENCRYPTION_KEY = 'admin-activity-e2e-webhook-secret-0123456789';
process.env.QQ_BOT_LINK_SECRET = 'admin-activity-e2e-bot-secret-0123456789abcdef';
process.env.YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN = token;
process.env.YCT_QQ_BOT_ADMIN_ACTIVITY_TIMEOUT_MS = '3000';
process.env.YCT_QQ_BOT_ADMIN_ACTIVITY_ENABLED = 'true';
process.env.LDPASS_ADMIN_ACTIVITY_STATE_DIR = `${sqlitePath}.notifications`;
process.env.LDPASS_ADMIN_ACTIVITY_FLUSH_INTERVAL_SECONDS = '3600';
delete process.env.YCT_QQ_BOT_ADMIN_ACTIVITY_URL;

let prisma;
let AdminActivityNotifierService;
let eventBus;
let notifier;
let received = [];
let server;
let serverUrl;
let flushAdminActivityNotifications;
let listQueuedAdminActivityNotifications;
const failOnceEventIds = new Set();

before(async () => {
  mkdirSync(testTempDir, { recursive: true });
  rmSync(sqlitePath, { force: true });

  execFileSync(process.execPath, [prismaCli, 'db', 'push'], {
    cwd: databaseDir,
    env: process.env,
    stdio: 'inherit',
  });

  const database = await import('@ldpass/database');
  const notifierModule = await import('../dist/modules/admin/admin-activity-notifier.service.js');
  const queueModule = await import('../dist/shared/notifications/admin-activity-queue.js');
  prisma = new database.PrismaClient(database.createPrismaClientOptions());
  AdminActivityNotifierService = notifierModule.AdminActivityNotifierService;
  flushAdminActivityNotifications = queueModule.flushAdminActivityNotifications;
  listQueuedAdminActivityNotifications = queueModule.listQueuedAdminActivityNotifications;

  server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      let body = null;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        body = null;
      }
      received.push({
        url: request.url,
        authorization: request.headers.authorization,
        body,
      });
      if (body?.eventId && failOnceEventIds.has(body.eventId)) {
        failOnceEventIds.delete(body.eventId);
        response.writeHead(500, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: false, error: 'temporary_failure' }));
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, sent: 1 }));
    });
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  serverUrl = `http://127.0.0.1:${address.port}/admin-activity`;
  process.env.YCT_QQ_BOT_ADMIN_ACTIVITY_URL = serverUrl;

  eventBus = new InMemoryEventBus();
  notifier = new AdminActivityNotifierService(prisma, eventBus);
  notifier.onModuleInit();
});

after(async () => {
  notifier?.onModuleDestroy();
  if (server) {
    await new Promise((resolveClose) => server.close(resolveClose));
  }
  await prisma?.$disconnect().catch(() => undefined);

  try {
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      rmSync(`${sqlitePath}${suffix}`, { force: true });
    }
    assert.equal(process.env.LDPASS_ADMIN_ACTIVITY_STATE_DIR, `${sqlitePath}.notifications`);
    rmSync(process.env.LDPASS_ADMIN_ACTIVITY_STATE_DIR, { recursive: true, force: true });
  } catch {
    // Windows 下 Prisma 连接关闭可能稍有延迟；.tmp 已加入 gitignore。
  }
});

test('后台新动态按机器人 /admin-activity 契约推送，审核动作不推送', async () => {
  const provider = await prisma.provider.create({
    data: {
      name: '测试发卡方',
      slug: `e2e-provider-${Date.now()}`,
    },
  });
  const user = await prisma.user.create({
    data: {
      username: `e2e_user_${Date.now().toString(36)}`,
      email: `e2e_user_${Date.now().toString(36)}@example.test`,
      passwordHash: 'test-password-hash',
      status: 'Active',
    },
  });
  const template = await prisma.passTemplate.create({
    data: {
      providerId: provider.id,
      category: 'account',
      benefitType: 'amount',
      displayName: '测试卡面模板',
      status: 'PendingReview',
    },
  });
  const version = await prisma.passTemplateVersion.create({
    data: {
      templateId: template.id,
      version: 1,
      title: '测试版本',
      cardStyle: {},
      fields: {},
      rules: {},
    },
  });
  const pass = await prisma.pass.create({
    data: {
      providerId: provider.id,
      templateId: template.id,
      templateVersionId: version.id,
      publicNumber: 'E2E-PASS-001',
    },
  });
  const dispute = await prisma.dispute.create({
    data: {
      userId: user.id,
      passId: pass.id,
      subjectType: 'pass',
      subjectId: pass.id,
      reason: '余额不对',
    },
  });

  await expectEvent(
    {
      type: 'UserRegistrationSubmitted',
      eventId: 'e2e-user-registration',
      occurredAt: '2026-12-19T12:00:00.000Z',
      actorType: 'user',
      actorId: user.id,
      payload: {
        userId: user.id,
        username: user.username,
        email: user.email,
        reviewInfo: '注册说明',
        registrationIp: '127.0.0.1',
        reviewMode: 'admin_review',
      },
    },
    (payload) => {
      assert.equal(payload.category, 'user');
      assert.equal(payload.title, '新用户注册待审核');
      assert.match(payload.detail, new RegExp(user.username));
      assert.match(payload.detail, /@example\.test/);
      assert.equal(payload.actorType, 'user');
    },
  );

  await expectEvent(
    {
      type: 'ProviderSubmitted',
      eventId: 'e2e-provider-submitted',
      occurredAt: '2026-12-19T12:01:00.000Z',
      actorType: 'provider',
      actorId: provider.id,
      payload: {
        providerId: provider.id,
        source: 'open_registration',
      },
    },
    (payload) => {
      assert.equal(payload.category, 'provider');
      assert.equal(payload.title, '新发卡方入驻申请');
      assert.match(payload.detail, /测试发卡方/);
      assert.equal(payload.actorType, 'provider');
    },
  );

  await expectEvent(
    {
      type: 'ProviderProfileChangeSubmitted',
      eventId: 'e2e-provider-profile',
      occurredAt: '2026-12-19T12:02:00.000Z',
      actorType: 'provider',
      actorId: provider.id,
      payload: {
        profileChangeRequestId: 'e2e-profile-request',
        providerId: provider.id,
        requestedBy: 'e2e-account',
        status: 'PendingReview',
      },
    },
    (payload) => {
      assert.equal(payload.category, 'provider');
      assert.equal(payload.title, '发卡方资料变更待审核');
      assert.match(payload.detail, /测试发卡方/);
    },
  );

  await expectEvent(
    {
      type: 'ProviderApiKeyChangeSubmitted',
      eventId: 'e2e-provider-api-key',
      occurredAt: '2026-12-19T12:03:00.000Z',
      actorType: 'provider',
      actorId: provider.id,
      payload: {
        providerId: provider.id,
        apiKeyChangeRequestId: 'e2e-api-key-request',
        kind: 'CreateApiKey',
        requestedBy: 'e2e-account',
      },
    },
    (payload) => {
      assert.equal(payload.category, 'provider');
      assert.equal(payload.title, '发卡方 API 密钥创建申请待审核');
    },
  );

  await expectEvent(
    {
      type: 'ProviderWebhookChangeSubmitted',
      eventId: 'e2e-provider-webhook',
      occurredAt: '2026-12-19T12:04:00.000Z',
      actorType: 'provider',
      actorId: provider.id,
      payload: {
        providerId: provider.id,
        webhookChangeRequestId: 'e2e-webhook-request',
        kind: 'CreateEndpoint',
        requestedBy: 'e2e-account',
        status: 'PendingReview',
      },
    },
    (payload) => {
      assert.equal(payload.category, 'provider');
      assert.equal(payload.title, '发卡方 Webhook 新增端点申请待审核');
    },
  );

  await expectEvent(
    {
      type: 'PassTemplateCreated',
      eventId: 'e2e-template-created',
      occurredAt: '2026-12-19T12:05:00.000Z',
      actorType: 'provider',
      actorId: 'e2e-account',
      payload: {
        providerId: provider.id,
        templateId: template.id,
        category: 'account',
        benefitType: 'amount',
        version: 1,
      },
    },
    (payload) => {
      assert.equal(payload.category, 'template');
      assert.equal(payload.title, '新卡面模板待审核');
      assert.match(payload.detail, /测试卡面模板/);
      assert.match(payload.detail, /v1/);
    },
  );

  await expectEvent(
    {
      type: 'PassTemplateUpdateSubmitted',
      eventId: 'e2e-template-updated',
      occurredAt: '2026-12-19T12:06:00.000Z',
      actorType: 'provider',
      actorId: 'e2e-account',
      payload: {
        providerId: provider.id,
        templateId: template.id,
        category: 'account',
        benefitType: 'amount',
        version: 2,
      },
    },
    (payload) => {
      assert.equal(payload.category, 'template');
      assert.equal(payload.title, '卡面模板新版待审核');
      assert.match(payload.detail, /v2/);
    },
  );

  await expectEvent(
    {
      type: 'PassTicketUpdateSubmitted',
      eventId: 'e2e-ticket-update',
      occurredAt: '2026-12-19T12:07:00.000Z',
      actorType: 'provider',
      actorId: 'e2e-account',
      payload: {
        ticketUpdateRequestId: 'e2e-ticket-request',
        passId: pass.id,
        providerId: provider.id,
        requestedBy: 'e2e-account',
      },
    },
    (payload) => {
      assert.equal(payload.category, 'ticket');
      assert.equal(payload.title, '票券字段变更申请待审核');
      assert.match(payload.detail, /E2E-PASS-001/);
    },
  );

  await expectEvent(
    {
      type: 'DisputeStatusChanged',
      eventId: 'e2e-dispute-submitted',
      occurredAt: '2026-12-19T12:08:00.000Z',
      actorType: 'user',
      actorId: user.id,
      payload: {
        disputeId: dispute.id,
        toStatus: 'Submitted',
        reason: '余额不对',
      },
    },
    (payload) => {
      assert.equal(payload.category, 'dispute');
      assert.equal(payload.title, '新争议提交');
      assert.match(payload.detail, new RegExp(user.username));
      assert.match(payload.detail, /余额不对/);
    },
  );

  await expectEvent(
    {
      type: 'UserAvatarChangeSubmitted',
      eventId: 'e2e-avatar-submitted',
      occurredAt: '2026-12-19T12:09:00.000Z',
      actorType: 'user',
      actorId: user.id,
      payload: {
        avatarChangeRequestId: 'e2e-avatar-request',
        userId: user.id,
        requestedBy: user.id,
        currentAvatarUrl: null,
        proposedAvatarUrl: 'https://example.test/avatar.png',
        source: 'image_url',
        status: 'PendingReview',
      },
    },
    (payload) => {
      assert.equal(payload.category, 'user');
      assert.equal(payload.title, '用户头像待审核');
      assert.match(payload.detail, new RegExp(user.username));
    },
  );

  await expectEvent(
    {
      type: 'StorageAlertRaised',
      eventId: 'e2e-storage-alert',
      occurredAt: '2026-12-19T12:10:00.000Z',
      actorType: 'system',
      actorId: 'storage-monitor',
      payload: {
        alertId: 'e2e-alert',
        drive: 'C:',
        freeBytes: '1073741824',
        totalBytes: '10737418240',
      },
    },
    (payload) => {
      assert.equal(payload.category, 'storage');
      assert.equal(payload.title, '服务器存储空间告警');
      assert.match(payload.detail, /C:/);
      assert.match(payload.detail, /1\.0 GB/);
    },
  );

  const countBeforeIgnored = received.length;
  await eventBus.publish({
    type: 'DisputeStatusChanged',
    eventId: 'e2e-dispute-approved',
    occurredAt: '2026-12-19T12:11:00.000Z',
    actorType: 'admin',
    actorId: 'e2e-admin',
    payload: {
      disputeId: dispute.id,
      fromStatus: 'Submitted',
      toStatus: 'Approved',
    },
  });
  await new Promise((resolveWait) => setTimeout(resolveWait, 150));
  assert.equal(received.length, countBeforeIgnored);
  assert.equal(
    received.every((request) => request.url === '/admin-activity'),
    true,
  );
  assert.equal(
    received.every((request) => request.authorization === `Bearer ${token}`),
    true,
  );
  assert.equal(
    received.every((request) => typeof request.body.eventId === 'string' && request.body.eventId),
    true,
  );
  assert.equal(
    received.every((request) => typeof request.body.occurredAt === 'string'),
    true,
  );

  const retryEventId = 'e2e-retry-queue';
  failOnceEventIds.add(retryEventId);
  const countBeforeRetry = received.length;
  await eventBus.publish({
    type: 'UserRegistrationSubmitted',
    eventId: retryEventId,
    occurredAt: '2026-12-19T12:11:30.000Z',
    actorType: 'user',
    actorId: user.id,
    payload: {
      userId: user.id,
      username: user.username,
      email: user.email,
      reviewInfo: '',
      registrationIp: '127.0.0.1',
      reviewMode: 'admin_review',
    },
  });
  await waitForNotification(countBeforeRetry, 5000);
  const retryDeadline = Date.now() + 5000;
  let queuedAfterFailure = await listQueuedAdminActivityNotifications();
  while (
    queuedAfterFailure.find((item) => item.id === retryEventId)?.attempts !== 1 &&
    Date.now() < retryDeadline
  ) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 20));
    queuedAfterFailure = await listQueuedAdminActivityNotifications();
  }
  assert.equal(
    queuedAfterFailure.some((item) => item.id === retryEventId),
    true,
  );
  assert.equal(queuedAfterFailure.find((item) => item.id === retryEventId)?.attempts, 1);
  const countBeforeFlush = received.length;
  await flushAdminActivityNotifications();
  await waitForNotification(countBeforeFlush, 5000);
  assert.equal(received[countBeforeFlush].body.eventId, retryEventId);
  const queuedAfterRetry = await listQueuedAdminActivityNotifications();
  assert.equal(
    queuedAfterRetry.some((item) => item.id === retryEventId),
    false,
  );

  process.env.YCT_QQ_BOT_ADMIN_ACTIVITY_ENABLED = 'false';
  const countBeforeDisabled = received.length;
  await eventBus.publish({
    type: 'UserRegistrationSubmitted',
    eventId: 'e2e-user-registration-disabled',
    occurredAt: '2026-12-19T12:12:00.000Z',
    actorType: 'user',
    actorId: user.id,
    payload: {
      userId: user.id,
      username: user.username,
      email: user.email,
      reviewInfo: '',
      registrationIp: '127.0.0.1',
      reviewMode: 'admin_review',
    },
  });
  await new Promise((resolveWait) => setTimeout(resolveWait, 150));
  assert.equal(received.length, countBeforeDisabled);
  process.env.YCT_QQ_BOT_ADMIN_ACTIVITY_ENABLED = 'true';
});

async function expectEvent(event, checkPayload) {
  const beforeCount = received.length;
  await eventBus.publish(event);
  const request = await waitForNotification(beforeCount, 5000);
  assert.ok(request.body);
  assert.equal(request.body.eventId, event.eventId);
  checkPayload(request.body);
}

async function waitForNotification(beforeCount, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (received.length > beforeCount) {
      return received[beforeCount];
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 20));
  }
  throw new Error('等待后台动态提醒超时。');
}
