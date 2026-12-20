import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import {
  UPDATE_ID_PATTERN,
  buildRequestBody,
  formatIsoWithOffset,
  generateUpdateId,
  parseExpectedMinutes,
  performNotify,
  resolveVersion,
  runCli,
  truncateText,
} from './ops-notify.mjs';

const TEST_TOKEN = 'test-ops-token-0123456789abcdef';
const TEST_VERSION = '2026.11.23';
const tempDirs = [];

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix = 'ldpass-ops-notify-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeEnv(url, token, extra = {}) {
  return {
    YCT_OPS_NOTIFY_URL: url,
    YCT_OPS_NOTIFY_TOKEN: token,
    YCT_OPS_NOTIFY_TIMEOUT_MS: '2000',
    ...extra,
  };
}

function captureLogger() {
  const lines = [];
  const push = (level) => (message) => lines.push(`[${level}] ${message}`);
  return {
    lines,
    info: push('INFO'),
    warn: push('WARN'),
    error: push('ERROR'),
    debug: push('DEBUG'),
    text: () => lines.join('\n'),
  };
}

function captureStream() {
  let text = '';
  return {
    write(chunk) {
      text += String(chunk);
      return true;
    },
    text: () => text,
  };
}

async function startMock(handler) {
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) {
      chunks.push(chunk);
    }

    const rawBody = Buffer.concat(chunks).toString('utf8');
    let json = null;
    try {
      json = JSON.parse(rawBody);
    } catch {
      // 保留 rawBody 供断言使用。
    }

    const record = {
      method: request.method,
      url: request.url,
      headers: request.headers,
      rawBody,
      json,
    };
    requests.push(record);

    if (handler) {
      await handler(request, response, record, requests.length);
      return;
    }

    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true, result: 'sent', sent: 1 }));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  return {
    server,
    requests,
    url: `http://127.0.0.1:${address.port}/ops-notify`,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function readState(stateFile) {
  return JSON.parse(readFileSync(stateFile, 'utf8'));
}

test('dry-run 输出合法 JSON，不发请求，也不写状态', async (t) => {
  const mock = await startMock(() => {
    throw new Error('dry-run 不应发送请求');
  });
  t.after(() => mock.close());

  const stateDir = makeTempDir();
  const logger = captureLogger();
  const result = await performNotify({
    phase: 'start',
    env: makeEnv(mock.url, TEST_TOKEN),
    stateDir,
    version: TEST_VERSION,
    summary: '账号与乘车码服务更新',
    expectedMinutes: 15,
    startedAt: '2026-11-23T21:00:00+08:00',
    dryRun: true,
    logger,
  });

  assert.equal(result.dryRun, true);
  assert.equal(result.ok, true);
  const body = JSON.parse(JSON.stringify(result.body));
  assert.equal(body.system, 'ldpass');
  assert.equal(body.phase, 'start');
  assert.equal(body.version, TEST_VERSION);
  assert.equal(body.summary, '账号与乘车码服务更新');
  assert.equal(body.expectedMinutes, 15);
  assert.equal(body.startedAt, '2026-11-23T21:00:00+08:00');
  assert.match(body.updateId, UPDATE_ID_PATTERN);
  assert.equal(mock.requests.length, 0);
  assert.equal(existsSync(join(stateDir, 'current-update.json')), false);

  const stdout = captureStream();
  const stderr = captureStream();
  const exitCode = await runCli(
    [
      'start',
      '--dry-run',
      '--root',
      stateDir,
      '--state-dir',
      stateDir,
      '--version',
      TEST_VERSION,
      '--summary',
      '测试 dry-run',
    ],
    {
      stdout,
      stderr,
      env: makeEnv(mock.url, TEST_TOKEN),
      now: new Date('2026-11-23T13:00:00Z'),
    },
  );

  assert.equal(exitCode, 0);
  const cliBody = JSON.parse(stdout.text().trim());
  assert.equal(cliBody.phase, 'start');
  assert.match(cliBody.updateId, UPDATE_ID_PATTERN);
  assert.equal(mock.requests.length, 0);
  assert.equal(existsSync(join(stateDir, 'current-update.json')), false);
});

test('start 和 end 复用同一个 updateId，并发送正确字段与请求头', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());

  const stateDir = makeTempDir();
  const env = makeEnv(mock.url, TEST_TOKEN);
  const start = await performNotify({
    phase: 'start',
    env,
    stateDir,
    version: TEST_VERSION,
    summary: '账号与乘车码服务更新',
    expectedMinutes: 15,
    startedAt: '2026-11-23T21:00:00+08:00',
  });

  assert.equal(start.ok, true);
  assert.equal(mock.requests.length, 1);
  assert.equal(mock.requests[0].method, 'POST');
  assert.equal(mock.requests[0].headers.authorization, `Bearer ${TEST_TOKEN}`);
  assert.equal(mock.requests[0].headers['content-type'], 'application/json');
  assert.equal(mock.requests[0].json.system, 'ldpass');
  assert.equal(mock.requests[0].json.phase, 'start');
  assert.equal(mock.requests[0].json.version, TEST_VERSION);
  assert.deepEqual(Object.keys(mock.requests[0].json).sort(), [
    'expectedMinutes',
    'phase',
    'startedAt',
    'summary',
    'system',
    'updateId',
    'version',
  ]);

  const end = await performNotify({
    phase: 'end',
    env,
    stateDir,
  });

  assert.equal(end.ok, true);
  assert.equal(end.updateId, start.updateId);
  assert.equal(mock.requests.length, 2);
  assert.equal(mock.requests[1].json.phase, 'end');
  assert.equal(mock.requests[1].json.updateId, start.updateId);
  assert.equal(mock.requests[1].json.version, TEST_VERSION);
  assert.deepEqual(Object.keys(mock.requests[1].json).sort(), [
    'phase',
    'system',
    'updateId',
    'version',
  ]);

  const state = readState(start.stateFile);
  assert.equal(state.updateId, start.updateId);
  assert.equal(state.active, false);
  assert.equal(state.completedPhase, 'end');
  assert.equal(state.phases.start.status, 'sent');
  assert.equal(state.phases.end.status, 'sent');
});

test('重复 end 在本地去重，不重复发送', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());

  const stateDir = makeTempDir();
  const env = makeEnv(mock.url, TEST_TOKEN);
  const logger = captureLogger();

  const start = await performNotify({
    phase: 'start',
    env,
    stateDir,
    version: TEST_VERSION,
    logger,
  });
  await performNotify({ phase: 'end', env, stateDir, logger });
  assert.equal(mock.requests.length, 2);

  const again = await performNotify({ phase: 'end', env, stateDir, logger });

  assert.equal(again.ok, true);
  assert.equal(again.skipped, true);
  assert.equal(again.duplicate, true);
  assert.equal(again.updateId, start.updateId);
  assert.equal(mock.requests.length, 2);
  assert.match(logger.text(), /已发送过|跳过重复通知/);
});

test('服务端返回 duplicate 时记录结果，不重试', async (t) => {
  const mock = await startMock((request, response, record) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        ok: true,
        result: record.json?.phase === 'end' ? 'duplicate' : 'sent',
        sent: record.json?.phase === 'end' ? 0 : 1,
      }),
    );
  });
  t.after(() => mock.close());

  const stateDir = makeTempDir();
  const env = makeEnv(mock.url, TEST_TOKEN);
  const logger = captureLogger();

  const start = await performNotify({
    phase: 'start',
    env,
    stateDir,
    version: TEST_VERSION,
    logger,
  });
  const end = await performNotify({ phase: 'end', env, stateDir, force: true, logger });

  assert.equal(end.ok, true);
  assert.equal(end.result, 'duplicate');
  assert.equal(end.updateId, start.updateId);
  assert.equal(mock.requests.length, 2);

  const state = readState(start.stateFile);
  assert.equal(state.phases.end.status, 'duplicate');
  assert.equal(state.active, false);

  const again = await performNotify({ phase: 'end', env, stateDir, logger });
  assert.equal(again.skipped, true);
  assert.equal(mock.requests.length, 2);
  assert.match(logger.text(), /duplicate/);
});

test('发布失败后能发 failed 和 rolled_back，rolled_back 使用回滚后的版本', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());

  const stateDir = makeTempDir();
  const env = makeEnv(mock.url, TEST_TOKEN);
  const longReason = '健康检查未通过，正在排查。'.repeat(20);
  const start = await performNotify({
    phase: 'start',
    env,
    stateDir,
    version: TEST_VERSION,
  });

  const failed = await performNotify({
    phase: 'failed',
    env,
    stateDir,
    reason: longReason,
  });
  const rolledBack = await performNotify({
    phase: 'rolled_back',
    env,
    stateDir,
    version: '2026.11.22',
    reason: '已回滚到上一版本',
  });

  assert.equal(failed.ok, true);
  assert.equal(rolledBack.ok, true);
  assert.equal(failed.updateId, start.updateId);
  assert.equal(rolledBack.updateId, start.updateId);
  assert.deepEqual(
    mock.requests.map((request) => request.json.phase),
    ['start', 'failed', 'rolled_back'],
  );
  assert.equal(mock.requests[1].json.version, TEST_VERSION);
  assert.equal(mock.requests[1].json.reason.length, 120);
  assert.equal(mock.requests[2].json.version, '2026.11.22');
  assert.equal(mock.requests[2].json.reason, '已回滚到上一版本');

  const state = readState(start.stateFile);
  assert.equal(state.active, false);
  assert.equal(state.completedPhase, 'rolled_back');
  assert.equal(state.phases.failed.status, 'sent');
  assert.equal(state.phases.rolled_back.status, 'sent');
});

test('mock 端点不可达时返回失败但不抛异常，CLI 退出码仍为 0，日志无 token', async (t) => {
  const mock = await startMock();
  const url = mock.url;
  await mock.close();

  const stateDir = makeTempDir();
  const env = makeEnv(url, TEST_TOKEN);
  const logger = captureLogger();
  const result = await performNotify({
    phase: 'start',
    env,
    stateDir,
    version: TEST_VERSION,
    logger,
  });

  assert.equal(result.ok, false);
  assert.equal(result.skipped, false);
  assert.match(logger.text(), /通知失败/);
  assert.doesNotMatch(logger.text(), new RegExp(TEST_TOKEN));
  assert.equal(readState(result.stateFile).phases.start.status, 'failed');

  const cliStateDir = makeTempDir();
  const stdout = captureStream();
  const stderr = captureStream();
  const exitCode = await runCli(
    ['start', '--root', cliStateDir, '--state-dir', cliStateDir, '--version', TEST_VERSION],
    {
      stdout,
      stderr,
      env: makeEnv(url, TEST_TOKEN, { LDPASS_OPS_STATE_DIR: cliStateDir }),
    },
  );

  assert.equal(exitCode, 0);
  assert.match(stderr.text(), /通知失败/);
  assert.doesNotMatch(stderr.text(), new RegExp(TEST_TOKEN));
  assert.doesNotMatch(stdout.text(), new RegExp(TEST_TOKEN));
});

test('mock 端点超时时按失败记录，不阻塞流程，日志脱敏', async (t) => {
  const mock = await startMock(() => {
    // 故意不响应，等待客户端超时。
  });
  t.after(() => mock.close());

  const stateDir = makeTempDir();
  const env = makeEnv(mock.url, TEST_TOKEN);
  const logger = captureLogger();
  const startedAt = Date.now();
  const result = await performNotify({
    phase: 'start',
    env,
    stateDir,
    version: TEST_VERSION,
    timeoutMs: 500,
    logger,
  });
  const elapsed = Date.now() - startedAt;

  assert.equal(result.ok, false);
  assert.ok(elapsed < 5000, `超时耗时异常：${elapsed}ms`);
  assert.match(logger.text(), /请求超时/);
  assert.doesNotMatch(logger.text(), new RegExp(TEST_TOKEN));
});

test('URL 查询串和响应体中的 secret 不会进入日志或状态文件', async (t) => {
  const querySecret = 'query-secret-9f8e7d6c5b4a';
  const mock = await startMock((request, response) => {
    response.writeHead(500, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        ok: false,
        error: `server echoed ${TEST_TOKEN} ${querySecret}`,
      }),
    );
  });
  t.after(() => mock.close());

  const stateDir = makeTempDir();
  const url = `${mock.url}?access_token=${querySecret}`;
  const logger = captureLogger();
  const result = await performNotify({
    phase: 'start',
    env: makeEnv(url, TEST_TOKEN),
    stateDir,
    version: TEST_VERSION,
    logger,
  });

  assert.equal(result.ok, false);
  assert.match(logger.text(), /通知失败/);
  assert.match(logger.text(), /HTTP 500/);
  assert.ok(logger.text().includes(new URL(url).origin));
  assert.doesNotMatch(logger.text(), new RegExp(TEST_TOKEN));
  assert.doesNotMatch(logger.text(), new RegExp(querySecret));
  assert.doesNotMatch(logger.text(), /\?access_token=/);

  const stateText = readFileSync(result.stateFile, 'utf8');
  assert.doesNotMatch(stateText, new RegExp(TEST_TOKEN));
  assert.doesNotMatch(stateText, new RegExp(querySecret));
});

test('未配置 URL/token 时跳过通知且不报错；dry-run 仍可输出 JSON', async (t) => {
  let fetchCalled = false;
  const fetchImpl = async () => {
    fetchCalled = true;
    throw new Error('不应调用');
  };
  const stateDir = makeTempDir();
  const logger = captureLogger();

  const result = await performNotify({
    phase: 'start',
    env: {},
    stateDir,
    version: TEST_VERSION,
    fetchImpl,
    logger,
  });

  assert.equal(result.ok, true);
  assert.equal(result.skipped, true);
  assert.equal(result.reason, 'not_configured');
  assert.equal(fetchCalled, false);
  assert.match(logger.text(), /未配置/);
  assert.equal(existsSync(join(stateDir, 'current-update.json')), false);

  const dryRun = await performNotify({
    phase: 'start',
    env: {},
    stateDir,
    version: TEST_VERSION,
    dryRun: true,
    fetchImpl,
    logger: captureLogger(),
  });
  assert.equal(dryRun.ok, true);
  assert.equal(dryRun.dryRun, true);
  assert.equal(dryRun.body.system, 'ldpass');
  assert.equal(fetchCalled, false);
});

test('支持从 token 文件读取 Bearer token', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());

  const stateDir = makeTempDir();
  const tokenFile = join(stateDir, 'token.txt');
  writeFileSync(tokenFile, 'file-token-0123456789abcdef\n', 'utf8');
  const env = {
    YCT_OPS_NOTIFY_URL: mock.url,
    YCT_OPS_NOTIFY_TOKEN_FILE: tokenFile,
    YCT_OPS_NOTIFY_TIMEOUT_MS: '2000',
  };

  const result = await performNotify({
    phase: 'start',
    env,
    stateDir,
    version: TEST_VERSION,
  });

  assert.equal(result.ok, true);
  assert.equal(mock.requests.length, 1);
  assert.equal(mock.requests[0].headers.authorization, 'Bearer file-token-0123456789abcdef');
});

test('cancelled 阶段复用 updateId 并关闭状态', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());

  const stateDir = makeTempDir();
  const env = makeEnv(mock.url, TEST_TOKEN);
  const start = await performNotify({
    phase: 'start',
    env,
    stateDir,
    version: TEST_VERSION,
  });
  const cancelled = await performNotify({ phase: 'cancelled', env, stateDir });

  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.updateId, start.updateId);
  assert.equal(mock.requests[1].json.phase, 'cancelled');
  assert.deepEqual(Object.keys(mock.requests[1].json).sort(), [
    'phase',
    'system',
    'updateId',
    'version',
  ]);

  const state = readState(start.stateFile);
  assert.equal(state.active, false);
  assert.equal(state.completedPhase, 'cancelled');
});

test('服务端返回 sent:0 时按成功记录（没有群开启提醒）', async (t) => {
  const mock = await startMock((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true, result: 'sent', sent: 0 }));
  });
  t.after(() => mock.close());

  const stateDir = makeTempDir();
  const env = makeEnv(mock.url, TEST_TOKEN);
  const result = await performNotify({
    phase: 'start',
    env,
    stateDir,
    version: TEST_VERSION,
  });

  assert.equal(result.ok, true);
  assert.equal(result.result, 'sent:0');
  assert.equal(result.sent, 0);
  assert.equal(readState(result.stateFile).phases.start.status, 'sent');
});

test('updateId 生成格式、文本截断和版本来源符合契约', () => {
  const updateId = generateUpdateId(new Date('2026-11-23T21:00:00Z'));
  assert.match(updateId, /^ldpass-\d{8}T\d{6}Z-[0-9a-f]{8}$/);
  assert.match(updateId, UPDATE_ID_PATTERN);
  assert.notEqual(updateId, generateUpdateId(new Date('2026-11-23T21:00:00Z')));
  assert.match(
    formatIsoWithOffset(new Date('2026-11-23T21:00:00Z')),
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/,
  );
  assert.equal(truncateText('a'.repeat(200)), 'a'.repeat(120));
  assert.equal(parseExpectedMinutes('999'), 180);
  assert.equal(parseExpectedMinutes('0'), 1);

  const body = buildRequestBody({
    phase: 'start',
    updateId,
    version: '1.2.3',
    summary: '更'.repeat(200),
    expectedMinutes: 180,
    startedAt: '2026-11-23T21:00:00+08:00',
  });
  assert.equal(Array.from(body.summary).length, 120);
  assert.equal(body.expectedMinutes, 180);

  const root = makeTempDir();
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ name: 'ldpass', version: '9.8.7' }),
    'utf8',
  );
  assert.deepEqual(resolveVersion({ root, env: {} }), {
    version: '9.8.7',
    source: 'package.json',
  });
  writeFileSync(
    join(root, 'DEPLOYMENT-MANIFEST.json'),
    JSON.stringify({ version: '9.8.8' }),
    'utf8',
  );
  assert.deepEqual(resolveVersion({ root, env: {} }), {
    version: '9.8.8',
    source: 'DEPLOYMENT-MANIFEST.json',
  });
});

test('非法 updateId 被拒绝，不会发请求', async (t) => {
  const mock = await startMock();
  t.after(() => mock.close());

  const stateDir = makeTempDir();
  const logger = captureLogger();
  const result = await performNotify({
    phase: 'start',
    env: makeEnv(mock.url, TEST_TOKEN),
    stateDir,
    updateId: 'bad id!',
    version: TEST_VERSION,
    logger,
  });

  assert.equal(result.ok, false);
  assert.equal(result.skipped, true);
  assert.equal(result.reason, 'invalid_update_id');
  assert.equal(mock.requests.length, 0);
  assert.match(logger.text(), /updateId/);
});
