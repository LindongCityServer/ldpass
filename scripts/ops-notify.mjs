#!/usr/bin/env node
/**
 * 临东通发布运维提醒 notifier。
 *
 * 只负责把发布阶段字段 POST 给雨城通运维提醒 relay；QQ 群消息由雨城通机器人生成。
 * 所有网络/配置错误都按 BestEffort 处理：默认退出码始终为 0，不阻断发布主流程。
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const SCRIPT_DIR = dirname(SCRIPT_PATH);
const DEFAULT_ROOT = resolve(SCRIPT_DIR, '..');

const SYSTEM_NAME = 'ldpass';
export const PHASES = Object.freeze(['start', 'end', 'failed', 'rolled_back', 'cancelled']);
const PHASE_SET = new Set(PHASES);
const TERMINAL_PHASES = new Set(['end', 'rolled_back', 'cancelled']);
export const UPDATE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,80}$/;

const DEFAULT_TIMEOUT_MS = 7000;
const MIN_TIMEOUT_MS = 5000;
const MAX_TIMEOUT_MS = 10000;
const MAX_TEXT_LENGTH = 120;
const MAX_VERSION_LENGTH = 80;
const STATE_DIR_NAME = '.ldpass-ops';
const STATE_FILE_NAME = 'current-update.json';
const USER_AGENT = 'ldpass-ops-notify/1.0';

const VALUE_OPTIONS = new Set([
  'root',
  'state-dir',
  'update-id',
  'version',
  'summary',
  'expected-minutes',
  'started-at',
  'reason',
  'timeout-ms',
  'env-file',
]);

export function createLogger({ verbose = false, quiet = false, stream = process.stderr } = {}) {
  const write = (level, message) => {
    if (quiet) {
      return;
    }
    stream.write(`[ldpass-ops] ${level} ${message}\n`);
  };

  return {
    info: (message) => write('INFO', message),
    warn: (message) => write('WARN', message),
    error: (message) => write('ERROR', message),
    debug: (message) => {
      if (verbose) {
        write('DEBUG', message);
      }
    },
  };
}

export function generateUpdateId(date = new Date()) {
  const stamp = date
    .toISOString()
    .replaceAll('-', '')
    .replaceAll(':', '')
    .replace(/\.\d{3}Z$/, 'Z');
  return `ldpass-${stamp}-${randomBytes(4).toString('hex')}`;
}

export function formatIsoWithOffset(date = new Date()) {
  const pad = (value) => String(Math.abs(value)).padStart(2, '0');
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absoluteOffset = Math.abs(offsetMinutes);

  return [
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    'T',
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`,
    sign,
    `${pad(Math.floor(absoluteOffset / 60))}:${pad(absoluteOffset % 60)}`,
  ].join('');
}

export function truncateText(value, maxLength = MAX_TEXT_LENGTH) {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const characters = Array.from(text);
  return characters.length > maxLength ? characters.slice(0, maxLength).join('') : text;
}

export function parseExpectedMinutes(value) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) {
    return null;
  }
  return Math.min(180, Math.max(1, parsed));
}

export function sanitizeUrl(value) {
  try {
    return new URL(String(value)).origin;
  } catch {
    return '[invalid-url]';
  }
}

function isLoopbackHost(hostname) {
  const host = String(hostname ?? '').toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '[::1]' ||
    host === '::1' ||
    host.startsWith('127.')
  );
}

export function redactText(value, secrets = []) {
  let text = String(value ?? '');

  for (const secret of secrets) {
    const raw = String(secret ?? '');
    if (raw.length < 4) {
      continue;
    }
    text = text.split(raw).join('***');
    const encoded = encodeURIComponent(raw);
    if (encoded !== raw) {
      text = text.split(encoded).join('***');
    }
  }

  text = text.replace(/Bearer\s+[^\s]+/gi, 'Bearer ***');
  text = text.replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
    try {
      return new URL(match).origin;
    } catch {
      return '[url]';
    }
  });
  text = text.replace(/\s+/g, ' ').trim();
  return truncateText(text, 240);
}

function readJsonFile(path) {
  try {
    if (!existsSync(path)) {
      return null;
    }
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

export function resolveVersion({ root = DEFAULT_ROOT, explicit, env = process.env } = {}) {
  const candidates = [];

  if (explicit) {
    candidates.push({ value: explicit, source: 'option' });
  }
  if (env.LDPASS_OPS_VERSION) {
    candidates.push({ value: env.LDPASS_OPS_VERSION, source: 'env:LDPASS_OPS_VERSION' });
  }

  const manifest = readJsonFile(join(root, 'DEPLOYMENT-MANIFEST.json'));
  if (manifest?.version) {
    candidates.push({ value: manifest.version, source: 'DEPLOYMENT-MANIFEST.json' });
  }

  const packageJson = readJsonFile(join(root, 'package.json'));
  if (packageJson?.version) {
    candidates.push({ value: packageJson.version, source: 'package.json' });
  }

  const deployInfo = readJsonFile(join(root, '.deploy-info.json'));
  if (deployInfo?.commit) {
    candidates.push({ value: String(deployInfo.commit).slice(0, 12), source: '.deploy-info.json' });
  }

  for (const candidate of candidates) {
    const value = truncateText(candidate.value, MAX_VERSION_LENGTH);
    if (value) {
      return { version: value, source: candidate.source };
    }
  }

  return { version: '', source: 'unresolved' };
}

export function getStateFile(root = DEFAULT_ROOT, stateDir = '') {
  const resolvedStateDir = stateDir
    ? isAbsolute(stateDir)
      ? stateDir
      : resolve(root, stateDir)
    : resolve(root, STATE_DIR_NAME);

  return {
    stateDir: resolvedStateDir,
    stateFile: join(resolvedStateDir, STATE_FILE_NAME),
  };
}

export function readStateFile(stateFile, logger = null) {
  if (!existsSync(stateFile)) {
    return null;
  }

  try {
    const state = JSON.parse(readFileSync(stateFile, 'utf8'));
    if (!state || typeof state !== 'object' || typeof state.updateId !== 'string') {
      return null;
    }
    return state;
  } catch (error) {
    logger?.warn(`读取 updateId 状态失败（${error?.name || 'Error'}），按无状态处理。`);
    return null;
  }
}

export function writeStateFile(stateFile, state) {
  mkdirSync(dirname(stateFile), { recursive: true });
  const tempFile = `${stateFile}.${process.pid}.tmp`;
  writeFileSync(tempFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8');

  try {
    renameSync(tempFile, stateFile);
  } catch {
    rmSync(stateFile, { force: true });
    renameSync(tempFile, stateFile);
  }
}

export function loadNotifyConfig({ env = process.env, root = DEFAULT_ROOT, url, token } = {}) {
  const enabledRaw = String(env.YCT_OPS_NOTIFY_ENABLED ?? '')
    .trim()
    .toLowerCase();
  const explicitlyDisabled = ['0', 'false', 'off', 'no', 'disabled'].includes(enabledRaw);
  const explicitlyEnabled = ['1', 'true', 'on', 'yes', 'enabled'].includes(enabledRaw);
  const enabled = explicitlyDisabled ? false : enabledRaw ? explicitlyEnabled : true;

  let resolvedToken = String(token ?? env.YCT_OPS_NOTIFY_TOKEN ?? '').trim();
  let tokenSource = resolvedToken ? 'env' : '';
  let tokenFileError = '';
  const tokenFile = String(env.YCT_OPS_NOTIFY_TOKEN_FILE ?? '').trim();

  if (!resolvedToken && tokenFile) {
    const tokenPath = isAbsolute(tokenFile) ? tokenFile : resolve(root, tokenFile);
    try {
      resolvedToken = readFileSync(tokenPath, 'utf8').trim();
      tokenSource = 'file';
    } catch (error) {
      tokenFileError = error?.code || 'read_error';
    }
  }

  const rawUrl = String(url ?? env.YCT_OPS_NOTIFY_URL ?? '').trim();
  let parsedUrl = null;
  let urlError = '';

  if (rawUrl) {
    try {
      parsedUrl = new URL(rawUrl);
      if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
        urlError = '仅支持 https/http';
        parsedUrl = null;
      }
    } catch {
      urlError = 'URL 格式无效';
      parsedUrl = null;
    }
  }

  const timeoutMs = parseBoundedInt(
    env.YCT_OPS_NOTIFY_TIMEOUT_MS,
    DEFAULT_TIMEOUT_MS,
    MIN_TIMEOUT_MS,
    MAX_TIMEOUT_MS,
  );
  const stateDir = String(env.LDPASS_OPS_STATE_DIR ?? '').trim();
  const missing = [];

  if (!rawUrl) {
    missing.push('YCT_OPS_NOTIFY_URL');
  }
  if (!resolvedToken) {
    missing.push(
      tokenFile ? 'YCT_OPS_NOTIFY_TOKEN_FILE（或文件内容为空）' : 'YCT_OPS_NOTIFY_TOKEN',
    );
  }

  return {
    enabled,
    url: rawUrl,
    parsedUrl,
    urlError,
    token: resolvedToken,
    tokenSource,
    tokenFileError,
    missing,
    timeoutMs,
    stateDir,
    secure: parsedUrl
      ? parsedUrl.protocol === 'https:' || isLoopbackHost(parsedUrl.hostname)
      : false,
    canSend: enabled && Boolean(parsedUrl) && Boolean(resolvedToken),
  };
}

function parseBoundedInt(value, fallback, min, max) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, parsed));
}

export function buildRequestBody({
  phase,
  updateId,
  version,
  summary,
  expectedMinutes,
  startedAt,
  reason,
}) {
  const body = {
    system: SYSTEM_NAME,
    phase,
    updateId,
    version,
  };

  if (phase === 'start') {
    if (summary) {
      body.summary = truncateText(summary);
    }
    if (expectedMinutes) {
      body.expectedMinutes = expectedMinutes;
    }
    if (startedAt) {
      body.startedAt = startedAt;
    }
  }

  if ((phase === 'failed' || phase === 'rolled_back') && reason) {
    body.reason = truncateText(reason);
  }

  return body;
}

function normalizeStartedAt(value, fallback, now) {
  for (const candidate of [value, fallback]) {
    if (!candidate) {
      continue;
    }
    const date = new Date(candidate);
    if (!Number.isNaN(date.getTime())) {
      return String(candidate);
    }
  }
  return formatIsoWithOffset(now);
}

function summarizeResponseBody(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) {
    return {};
  }

  try {
    const data = JSON.parse(trimmed);
    if (!data || typeof data !== 'object') {
      return {};
    }

    return {
      result: typeof data.result === 'string' ? truncateText(data.result, 40) : undefined,
      sent: Number.isInteger(data.sent) ? data.sent : undefined,
      ok: typeof data.ok === 'boolean' ? data.ok : undefined,
      error: typeof data.error === 'string' ? truncateText(data.error, 160) : undefined,
    };
  } catch {
    return {};
  }
}

function describeFetchError(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return '请求超时';
  }

  const parts = [error?.message];
  if (error?.cause?.code) {
    parts.push(error.cause.code);
  }
  if (error?.cause?.message && error.cause.message !== error.message) {
    parts.push(error.cause.message);
  }
  if (error?.code && !parts.includes(error.code)) {
    parts.push(error.code);
  }

  return parts.filter(Boolean).join(' / ') || '未知网络错误';
}

async function postNotification({ config, body, fetchImpl, timeoutMs }) {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, error: '当前运行环境没有 fetch' };
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetchImpl(config.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      redirect: 'error',
    });

    const responseText = (await response.text()).slice(0, 65536);
    const summary = summarizeResponseBody(responseText);

    if (!response.ok) {
      return {
        ok: false,
        httpStatus: response.status,
        result: summary.result,
        sent: summary.sent,
        error: redactText(`HTTP ${response.status}`, [config.token]),
      };
    }

    return {
      ok: true,
      httpStatus: response.status,
      result: summary.result,
      sent: summary.sent,
      okBody: summary.ok,
    };
  } catch (error) {
    return {
      ok: false,
      error: timedOut
        ? `请求超时（${timeoutMs}ms）`
        : redactText(describeFetchError(error), [config.token]),
    };
  } finally {
    clearTimeout(timer);
  }
}

function isDoneStatus(status) {
  return status === 'sent' || status === 'duplicate';
}

function createState({ phase, updateId, version, summary, expectedMinutes, startedAt, now }) {
  const state = {
    system: SYSTEM_NAME,
    updateId,
    version,
    createdAt: now.toISOString(),
    active: true,
    phases: {},
  };

  if (phase === 'start') {
    state.startedAt = startedAt;
    if (summary) {
      state.summary = summary;
    }
    if (expectedMinutes) {
      state.expectedMinutes = expectedMinutes;
    }
  } else {
    state.startedAt = startedAt || formatIsoWithOffset(now);
  }

  return state;
}

/**
 * 发送一个发布阶段通知。
 *
 * 网络/配置错误不会抛出，而是返回 { ok:false, skipped? }；调用方应只记录日志。
 */
export async function performNotify(options = {}) {
  const {
    phase,
    root = DEFAULT_ROOT,
    env = process.env,
    logger = createLogger(),
    fetchImpl = globalThis.fetch,
    now = new Date(),
    dryRun = false,
    force = false,
    stateDir,
    updateId: explicitUpdateId,
    version: explicitVersion,
    summary,
    expectedMinutes,
    startedAt,
    reason,
    timeoutMs: timeoutOverride,
  } = options;

  if (!PHASE_SET.has(phase)) {
    throw new Error(`未知 phase：${phase}`);
  }

  const config = loadNotifyConfig({ env, root });
  const { stateFile } = getStateFile(root, stateDir || config.stateDir);
  const state = readStateFile(stateFile, logger);
  const secrets = [config.token, env.YCT_OPS_NOTIFY_TOKEN, env.YCT_OPS_NOTIFY_TOKEN_FILE].filter(
    Boolean,
  );

  if (!dryRun) {
    if (!config.enabled) {
      logger.info('YCT_OPS_NOTIFY_ENABLED=false，跳过运维提醒。');
      return { ok: true, skipped: true, reason: 'disabled', phase };
    }

    if (config.urlError) {
      logger.warn(`YCT_OPS_NOTIFY_URL 无效（${config.urlError}），跳过运维提醒。`);
      return { ok: true, skipped: true, reason: 'invalid_config', phase };
    }

    if (!config.canSend) {
      const missing = config.missing.join(' / ') || 'YCT_OPS_NOTIFY_URL / TOKEN';
      const fileHint = config.tokenFileError
        ? `（读取 token 文件失败：${config.tokenFileError}）`
        : '';
      logger.info(`未配置 ${missing}${fileHint}，跳过 phase=${phase} 运维提醒（本地/CI 正常）。`);
      return { ok: true, skipped: true, reason: 'not_configured', phase };
    }

    if (!config.secure) {
      logger.warn('YCT_OPS_NOTIFY_URL 不是 HTTPS，仅建议在本地 mock 联调时使用。');
    }
  }

  let updateId = String(explicitUpdateId ?? '').trim();
  if (phase === 'start' && !updateId) {
    updateId = generateUpdateId(now);
  }
  if (!updateId) {
    updateId = String(state?.updateId ?? '').trim();
  }

  if (!updateId) {
    logger.warn(
      `缺少 updateId（没有找到上次 start 状态，也未传 --update-id），跳过 phase=${phase}。`,
    );
    return { ok: false, skipped: true, reason: 'missing_update_id', phase };
  }

  if (!UPDATE_ID_PATTERN.test(updateId)) {
    logger.warn(`updateId 不符合 1-80 位 [A-Za-z0-9._:-] 规则，跳过 phase=${phase}。`);
    return { ok: false, skipped: true, reason: 'invalid_update_id', phase };
  }

  const prior =
    state?.updateId === updateId && state?.phases && typeof state.phases === 'object'
      ? state.phases[phase]
      : null;

  if (!force && prior && isDoneStatus(prior.status)) {
    logger.info(`phase=${phase} updateId=${updateId} 已发送过（${prior.status}），跳过重复通知。`);
    return {
      ok: true,
      skipped: true,
      duplicate: true,
      phase,
      updateId,
      result: prior.status,
      httpStatus: prior.httpStatus,
    };
  }

  let version = truncateText(explicitVersion, MAX_VERSION_LENGTH);
  if (!version && state?.updateId === updateId) {
    version = truncateText(state.version, MAX_VERSION_LENGTH);
  }
  if (!version) {
    const resolved = resolveVersion({ root, env });
    version = resolved.version;
    if (version) {
      logger.debug(`version 来源：${resolved.source}`);
    }
  }
  if (!version) {
    logger.warn('无法从 package.json / DEPLOYMENT-MANIFEST.json 解析 version，跳过运维提醒。');
    return { ok: false, skipped: true, reason: 'missing_version', phase, updateId };
  }

  const normalizedStartedAt =
    phase === 'start'
      ? normalizeStartedAt(startedAt, state?.updateId === updateId ? state.startedAt : null, now)
      : undefined;
  const normalizedExpectedMinutes =
    phase === 'start'
      ? (parseExpectedMinutes(expectedMinutes) ??
        (state?.updateId === updateId ? (state.expectedMinutes ?? null) : null))
      : null;

  const body = buildRequestBody({
    phase,
    updateId,
    version,
    summary,
    expectedMinutes: normalizedExpectedMinutes,
    startedAt: normalizedStartedAt,
    reason,
  });

  if (dryRun) {
    logger.info(
      `dry-run phase=${phase} updateId=${updateId}，只打印 JSON，不发送请求${
        config.parsedUrl ? `（url=${config.parsedUrl.origin}）` : '（未配置 URL）'
      }。`,
    );
    return {
      ok: true,
      dryRun: true,
      phase,
      updateId,
      version,
      body,
      stateFile,
    };
  }

  if (state?.updateId && state.updateId !== updateId && state.active && phase === 'start') {
    logger.info(`覆盖未完成的旧 updateId=${state.updateId}，新 updateId=${updateId}。`);
  }

  const nextState =
    state?.updateId === updateId
      ? { ...state, phases: { ...(state.phases ?? {}) } }
      : createState({
          phase,
          updateId,
          version,
          summary: summary ? redactText(summary, secrets) : summary,
          expectedMinutes: normalizedExpectedMinutes,
          startedAt: normalizedStartedAt,
          now,
        });

  if (nextState.system === undefined) {
    nextState.system = SYSTEM_NAME;
  }
  if (phase === 'start') {
    nextState.version = version;
    nextState.startedAt = normalizedStartedAt;
    nextState.active = true;
    nextState.completedAt = undefined;
    nextState.completedPhase = undefined;
    if (summary) {
      nextState.summary = redactText(summary, secrets);
    }
    if (normalizedExpectedMinutes) {
      nextState.expectedMinutes = normalizedExpectedMinutes;
    }
  }

  nextState.phases[phase] = {
    status: 'pending',
    at: now.toISOString(),
  };

  try {
    writeStateFile(stateFile, nextState);
  } catch (error) {
    logger.warn(`写入 updateId 状态失败（${error?.code || 'write_error'}），本次仍尝试发送。`);
  }

  const response = await postNotification({
    config,
    body,
    fetchImpl,
    timeoutMs: timeoutOverride
      ? parseBoundedInt(timeoutOverride, config.timeoutMs, 100, MAX_TIMEOUT_MS)
      : config.timeoutMs,
  });

  let resultLabel = 'failed';
  if (response.ok) {
    if (response.result === 'duplicate') {
      resultLabel = 'duplicate';
    } else if (response.sent === 0) {
      resultLabel = 'sent:0';
    } else if (response.result) {
      resultLabel = response.result;
    } else {
      resultLabel = 'sent';
    }
  }

  nextState.phases[phase] = {
    status: response.ok ? (resultLabel === 'duplicate' ? 'duplicate' : 'sent') : 'failed',
    at: now.toISOString(),
    httpStatus: response.httpStatus ?? null,
    result: resultLabel,
    ...(response.error ? { error: redactText(response.error, secrets) } : {}),
  };

  if (response.ok && TERMINAL_PHASES.has(phase)) {
    nextState.active = false;
    nextState.completedAt = now.toISOString();
    nextState.completedPhase = phase;
  }

  try {
    writeStateFile(stateFile, nextState);
  } catch (error) {
    logger.warn(`写入 updateId 状态失败（${error?.code || 'write_error'}）。`);
  }

  const origin = config.parsedUrl ? config.parsedUrl.origin : '[未配置]';
  if (!response.ok) {
    logger.warn(
      `phase=${phase} updateId=${updateId} 通知失败（不影响发布）：${
        response.error || '未知错误'
      }；url=${origin}`,
    );
  } else if (resultLabel === 'duplicate') {
    logger.info(`phase=${phase} updateId=${updateId} 服务端返回 duplicate，不重试；url=${origin}`);
  } else {
    const sentText = response.sent === undefined ? '' : ` sent=${response.sent}`;
    logger.info(
      `phase=${phase} updateId=${updateId} 已发送 result=${resultLabel}${sentText} http=${
        response.httpStatus ?? '?'
      }；url=${origin}`,
    );
  }

  return {
    ok: response.ok,
    phase,
    updateId,
    version,
    result: resultLabel,
    httpStatus: response.httpStatus ?? null,
    sent: response.sent,
    skipped: false,
    dryRun: false,
    stateFile,
    body,
  };
}

function parseCliArguments(argv) {
  const [command, ...rest] = argv;
  const options = {};

  for (let index = 0; index < rest.length; index++) {
    const token = rest[index];
    if (!token.startsWith('--')) {
      throw new Error(`无法识别的参数：${token}`);
    }

    const equalsIndex = token.indexOf('=');
    const key = token.slice(2, equalsIndex === -1 ? undefined : equalsIndex);
    if (!key) {
      throw new Error('参数名不能为空');
    }

    if (equalsIndex !== -1) {
      options[key] = token.slice(equalsIndex + 1);
      continue;
    }

    if (VALUE_OPTIONS.has(key)) {
      const value = rest[++index];
      if (value === undefined) {
        throw new Error(`参数 --${key} 缺少值`);
      }
      options[key] = value;
      continue;
    }

    options[key] = true;
  }

  return { command, options };
}

function printHelp(stdout) {
  stdout.write(`临东通发布运维提醒 notifier

用法：
  node scripts/ops-notify.mjs <phase> [options]
  node scripts/ops-notify.mjs status [--state-dir DIR]

phase：
  start | end | failed | rolled_back | cancelled

常用参数：
  --summary TEXT             start 阶段一句话（最多 120 字）
  --expected-minutes N       start 阶段预计分钟数（1-180）
  --started-at ISO           start 阶段开始时间（默认当前时间）
  --reason TEXT              failed / rolled_back 原因（最多 120 字）
  --version TEXT             版本号；默认从 package.json / DEPLOYMENT-MANIFEST.json 读取
  --update-id ID             手动指定 updateId；非 start 阶段默认复用状态文件
  --state-dir DIR            updateId 状态目录，默认 <root>/.ldpass-ops
  --root DIR                 包根目录，默认脚本上一级
  --env-file PATH            手动执行时从 .env 读取 URL/token（已存在的环境变量优先）
  --dry-run                  只打印将发送的 JSON，不发请求
  --force                    忽略本地“已发送”去重，强制再发一次
  --timeout-ms N             请求超时，默认 7000
  --json                     输出机器可读结果 JSON
  --strict                   通知失败时返回非 0（默认始终返回 0）
  --quiet                    不打印日志
  --verbose                  打印调试日志

环境变量：
  YCT_OPS_NOTIFY_URL         雨城通运维提醒 relay 地址（必须由雨城通运维提供）
  YCT_OPS_NOTIFY_TOKEN       Bearer token
  YCT_OPS_NOTIFY_TOKEN_FILE  可选，从文件读取 token
  YCT_OPS_NOTIFY_TIMEOUT_MS  请求超时，默认 7000，范围 5000-10000
  YCT_OPS_NOTIFY_ENABLED     设为 false 可全局跳过
  LDPASS_OPS_STATE_DIR       可选，覆盖状态目录
  LDPASS_OPS_VERSION         可选，覆盖版本号

示例：
  node scripts/ops-notify.mjs start --env-file .env --summary "账号与乘车码服务更新" --expected-minutes 15
  node scripts/ops-notify.mjs end --env-file .env
  node scripts/ops-notify.mjs failed --env-file .env --reason "健康检查未通过，正在排查"
  node scripts/ops-notify.mjs rolled_back --env-file .env --version 2026.11.22 --reason "已回滚到上一版本"
  node scripts/ops-notify.mjs start --dry-run
`);
}

function unquoteEnvValue(value) {
  if (value.length < 2) {
    return value;
  }

  const first = value[0];
  const last = value[value.length - 1];
  if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
    return value.slice(1, -1);
  }

  return value;
}

function loadEnvFileInto(path, targetEnv) {
  const resolvedPath = isAbsolute(path) ? path : resolve(path);
  if (!existsSync(resolvedPath)) {
    throw new Error(`找不到 env 文件：${resolvedPath}`);
  }

  const content = readFileSync(resolvedPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }

    const separatorIndex = line.indexOf('=');
    if (separatorIndex <= 0) {
      continue;
    }

    const key = line.slice(0, separatorIndex).trim();
    if (
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ||
      (targetEnv[key] !== undefined && targetEnv[key] !== '')
    ) {
      continue;
    }

    targetEnv[key] = unquoteEnvValue(line.slice(separatorIndex + 1).trim());
  }

  return resolvedPath;
}

/**
 * CLI 入口；返回进程退出码。默认 BestEffort，只有 --strict 才在通知失败时返回非 0。
 */
export async function runCli(
  argv = process.argv.slice(2),
  {
    stdout = process.stdout,
    stderr = process.stderr,
    env = process.env,
    fetchImpl = globalThis.fetch,
    now = new Date(),
  } = {},
) {
  const quiet = argv.includes('--quiet');
  const verbose = argv.includes('--verbose');
  const logger = createLogger({ quiet, verbose, stream: stderr });

  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    printHelp(stdout);
    return 0;
  }

  let parsed;
  try {
    parsed = parseCliArguments(argv);
  } catch (error) {
    logger.error(redactText(error?.message || String(error), [env.YCT_OPS_NOTIFY_TOKEN]));
    return 2;
  }

  const { command, options } = parsed;
  const root = options.root ? resolve(String(options.root)) : DEFAULT_ROOT;

  let effectiveEnv = env;
  if (options['env-file']) {
    try {
      effectiveEnv = { ...env };
      loadEnvFileInto(String(options['env-file']), effectiveEnv);
    } catch (error) {
      logger.warn(redactText(error?.message || String(error), [env.YCT_OPS_NOTIFY_TOKEN]));
    }
  }

  const stateDir = options['state-dir'] ? String(options['state-dir']) : undefined;

  if (command === 'status') {
    const { stateFile } = getStateFile(root, stateDir || effectiveEnv.LDPASS_OPS_STATE_DIR || '');
    const state = readStateFile(stateFile, logger);
    if (!state) {
      logger.info(`没有找到更新状态：${stateFile}`);
      return 0;
    }
    stdout.write(`${JSON.stringify({ stateFile, ...state }, null, 2)}\n`);
    return 0;
  }

  if (!PHASE_SET.has(command)) {
    logger.error(`未知 phase：${command}`);
    return 2;
  }

  const strict = Boolean(options.strict);
  const dryRun = Boolean(options['dry-run']);

  try {
    const result = await performNotify({
      phase: command,
      root,
      env: effectiveEnv,
      logger,
      fetchImpl,
      now,
      dryRun,
      force: Boolean(options.force),
      stateDir,
      updateId: options['update-id'],
      version: options.version,
      summary: options.summary,
      expectedMinutes: options['expected-minutes'],
      startedAt: options['started-at'],
      reason: options.reason,
      timeoutMs: options['timeout-ms'],
    });

    if (dryRun) {
      if (result.body) {
        stdout.write(`${JSON.stringify(result.body)}\n`);
      }
    } else if (options.json) {
      stdout.write(`${JSON.stringify(result)}\n`);
    } else if (!result.skipped) {
      stdout.write(
        `[ldpass-ops] ${result.phase} ${result.ok ? 'ok' : 'failed'} updateId=${result.updateId}\n`,
      );
    }

    return strict && !result.ok ? 1 : 0;
  } catch (error) {
    logger.error(
      redactText(error?.message || String(error), [
        effectiveEnv.YCT_OPS_NOTIFY_TOKEN,
        effectiveEnv.YCT_OPS_NOTIFY_TOKEN_FILE,
      ]),
    );
    return strict ? 1 : 0;
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
const currentPath = resolve(SCRIPT_PATH);
const isDirectRun =
  process.platform === 'win32'
    ? invokedPath.toLowerCase() === currentPath.toLowerCase()
    : invokedPath === currentPath;

if (isDirectRun) {
  process.exitCode = await runCli();
}
