#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const packageRoot = scriptDir;
const envPath = resolveEnvPath(process.env.LDPASS_ENV_FILE || '.env');
const requiredNodeMajor = 24;

process.chdir(packageRoot);
assertNodeRuntime();
assertFile(resolve(packageRoot, 'start.mjs'), '缺少 start.mjs，请确认部署包完整。');
assertFile(envPath, `缺少生产环境变量文件：${envPath}。请先复制 .env.example 为 .env 并填写密钥。`);

loadEnvFile(envPath);
normalizeDatabaseUrl();

process.env.NODE_ENV = 'production';
process.env.PORT = '3200';
process.env.HOSTNAME = process.env.HOSTNAME || '0.0.0.0';
process.env.PROJECT_ROOT_PATH = process.env.PROJECT_ROOT_PATH || packageRoot;
process.env.PROJECT_DATA_PATH = process.env.PROJECT_DATA_PATH || resolve(packageRoot, 'data');

mkdirSync(process.env.PROJECT_DATA_PATH, { recursive: true });
mkdirSync(resolve(packageRoot, 'logs'), { recursive: true });

const opsNotifier = await loadOpsNotifier();
let opsUpdateId = null;
const opsStartPromise = notifyOps('start', {
  summary: process.env.LDPASS_OPS_NOTIFY_SUMMARY || '临东通服务启动',
  expectedMinutes: readPositiveInt(process.env.LDPASS_OPS_EXPECTED_MINUTES, 3),
}).then((result) => {
  if (result?.updateId) {
    opsUpdateId = result.updateId;
  }
  return result;
});

try {
  prepareSqliteDatabaseFile();
} catch (error) {
  console.error('[ldpass] 准备 SQLite 数据文件失败，已停止启动。');
  console.error(error instanceof Error ? error.message : String(error));
  await notifyAfterStart('failed', { reason: '准备 SQLite 数据文件失败，服务未启动' });
  process.exit(1);
}

const secretProblems = getProductionSecretProblems();
if (secretProblems.length > 0) {
  printSecretProblems(secretProblems);
  await notifyAfterStart('failed', { reason: '生产环境密钥配置不安全，启动被拒绝' });
  process.exit(1);
}

let schemaExitCode;
try {
  schemaExitCode = await syncDatabaseSchema();
} catch (error) {
  console.error('[ldpass] 数据库结构同步异常，已停止启动。');
  console.error(error instanceof Error ? error.message : String(error));
  await notifyAfterStart('failed', { reason: '数据库结构同步异常，服务未启动' });
  process.exit(1);
}

if (schemaExitCode !== 0) {
  await notifyAfterStart('failed', { reason: '数据库结构同步失败，服务未启动' });
  process.exit(schemaExitCode);
}

console.log('[ldpass] 部署准备完成。');
console.log(`[ldpass] package root: ${packageRoot}`);
console.log(`[ldpass] env file: ${envPath}`);
console.log(`[ldpass] data path: ${process.env.PROJECT_DATA_PATH}`);
console.log('[ldpass] starting on 0.0.0.0:3200');

try {
  await import(pathToFileURL(resolve(packageRoot, 'start.mjs')).href);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[ldpass] Next.js 服务启动失败：${message}`);
  await notifyAfterStart('failed', { reason: 'Next.js 服务启动失败' });
  process.exit(1);
}

startHealthWatch();

function resolveEnvPath(value) {
  return isAbsolute(value) ? value : resolve(packageRoot, value);
}

function assertNodeRuntime() {
  const major = Number.parseInt(process.versions.node.split('.')[0] || '', 10);
  if (major === requiredNodeMajor || process.env.LDPASS_ALLOW_UNSUPPORTED_NODE === 'true') {
    return;
  }

  console.error(
    `[ldpass] Node 版本不匹配：当前 ${process.version}，部署包要求 Node v${requiredNodeMajor}.x。`,
  );
  console.error('[ldpass] 如仅本地临时调试，可设置 LDPASS_ALLOW_UNSUPPORTED_NODE=true。');
  process.exit(1);
}

function assertFile(path, message) {
  if (!existsSync(path)) {
    console.error(`[ldpass] ${message}`);
    process.exit(1);
  }
}

async function loadOpsNotifier() {
  const candidates = [
    resolve(scriptDir, 'ops-notify.mjs'),
    resolve(packageRoot, 'ops-notify.mjs'),
    resolve(packageRoot, 'scripts', 'ops-notify.mjs'),
  ];

  for (const candidate of candidates) {
    if (!existsSync(candidate)) {
      continue;
    }

    try {
      return await import(pathToFileURL(candidate).href);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[ldpass] 加载运维提醒脚本失败（${candidate}）：${message}`);
      return null;
    }
  }

  console.log('[ldpass] 未找到 ops-notify.mjs，跳过运维提醒。');
  return null;
}

/**
 * 运维提醒是旁路能力：任何异常都只记录脱敏日志，不改变启动结果。
 */
async function notifyOps(phase, options = {}) {
  if (!opsNotifier) {
    return null;
  }

  try {
    return await opsNotifier.performNotify({
      phase,
      root: packageRoot,
      env: process.env,
      ...options,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const redact = typeof opsNotifier.redactText === 'function' ? opsNotifier.redactText : String;
    console.warn(
      `[ldpass] 运维提醒 ${phase} 调用异常（已忽略）：${redact(
        message,
        [process.env.YCT_OPS_NOTIFY_TOKEN].filter(Boolean),
      )}`,
    );
    return null;
  }
}

/**
 * start 结束后再发终态；即使状态文件写入失败，也用内存里的 updateId 对齐。
 */
async function notifyAfterStart(phase, options = {}) {
  await opsStartPromise;
  const updateId = options.updateId || opsUpdateId;
  return notifyOps(phase, {
    ...options,
    ...(updateId ? { updateId } : {}),
  });
}

function startHealthWatch() {
  if (!opsNotifier) {
    return;
  }

  const port = readPositiveInt(process.env.PORT, 3200);
  const healthUrl = `http://127.0.0.1:${port}/api/health`;
  const timeoutSeconds = readPositiveInt(process.env.LDPASS_OPS_HEALTH_TIMEOUT_SECONDS, 120);
  const deadline = Date.now() + timeoutSeconds * 1000;
  let finished = false;

  const check = async () => {
    if (finished) {
      return;
    }

    try {
      const response = await fetch(healthUrl, {
        cache: 'no-store',
        signal: AbortSignal.timeout(3000),
      });
      if (response.ok) {
        const body = await response.json().catch(() => null);
        if (body?.ok === true) {
          finished = true;
          await notifyAfterStart('end');
          return;
        }
      }
    } catch {
      // 服务刚启动时连接失败是正常现象，继续等待。
    }

    if (Date.now() >= deadline) {
      finished = true;
      await notifyAfterStart('failed', { reason: '服务启动后健康检查未通过' });
      return;
    }

    setTimeout(check, 2000);
  };

  setTimeout(check, 1000);
}

function readPositiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function loadEnvFile(path) {
  const content = readFileSync(path, 'utf8');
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
      (process.env[key] !== undefined && process.env[key] !== '')
    ) {
      continue;
    }

    process.env[key] = unquoteEnvValue(line.slice(separatorIndex + 1).trim());
  }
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

function normalizeDatabaseUrl() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl?.startsWith('file:')) {
    return;
  }

  const rawPath = databaseUrl.slice('file:'.length);
  if (rawPath === ':memory:') {
    return;
  }

  const sqlitePath =
    isAbsolute(rawPath) || /^[a-zA-Z]:[\\/]/.test(rawPath)
      ? rawPath
      : resolve(packageRoot, rawPath);

  process.env.DATABASE_URL = `file:${sqlitePath.replaceAll('\\', '/')}`;
}

function prepareSqliteDatabaseFile() {
  const sqlitePath = getSqliteDatabasePath();
  if (!sqlitePath) {
    return;
  }

  mkdirSync(dirname(sqlitePath), { recursive: true });

  if (!existsSync(sqlitePath)) {
    return;
  }

  const stats = statSync(sqlitePath);
  if (stats.isFile() && stats.size === 0) {
    rmSync(sqlitePath, { force: true });
    console.warn('[ldpass] 已删除 0 字节 SQLite 文件，Prisma 将重新创建数据库。');
  }
}

function getSqliteDatabasePath() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl?.startsWith('file:')) {
    return null;
  }

  const rawPath = databaseUrl.slice('file:'.length);
  if (rawPath === ':memory:') {
    return null;
  }

  return rawPath;
}

function getProductionSecretProblems() {
  const requiredKeys = [
    'SESSION_SECRET',
    'PROVIDER_API_KEY_SECRET',
    'WEBHOOK_SECRET_ENCRYPTION_KEY',
    'PASSWORD_PEPPER',
    'PIN_PEPPER',
  ];
  const problems = [];

  for (const key of requiredKeys) {
    const value = (process.env[key] || '').trim();

    if (!value) {
      problems.push(`${key} 未配置`);
      continue;
    }

    if (value.length < 16) {
      problems.push(`${key} 长度不足 16 个字符`);
      continue;
    }

    if (/replace-with|请替换|示例|changeme/i.test(value)) {
      problems.push(`${key} 仍是示例占位符`);
    }
  }

  return problems;
}

function printSecretProblems(problems) {
  console.error('[ldpass] 生产环境密钥配置不安全，已拒绝启动：');
  for (const problem of problems) {
    console.error(`  - ${problem}`);
  }
  console.error('[ldpass] 请为每个密钥生成独立的随机值，例如：');
  console.error(
    "  node -e \"console.log(require('crypto').randomBytes(48).toString('base64url'))\"",
  );
  console.error(
    '[ldpass] 替换 pepper 前请先阅读 PASSWORD_PEPPER_LEGACY / PIN_PEPPER_LEGACY 的迁移说明。',
  );
}

async function syncDatabaseSchema() {
  if (process.env.LDPASS_SKIP_DB_PUSH === 'true') {
    console.log('[ldpass] 已跳过数据库结构同步。');
    return 0;
  }

  const databasePackageDir = resolve(packageRoot, 'packages/database');
  const schemaPath = resolve(databasePackageDir, 'prisma/schema.prisma');
  const prismaCliPath = resolve(packageRoot, 'node_modules/prisma/build/index.js');

  if (!existsSync(schemaPath)) {
    console.error(`[ldpass] 缺少 Prisma schema：${schemaPath}。请确认部署包完整。`);
    return 1;
  }
  if (!existsSync(prismaCliPath)) {
    console.error(`[ldpass] 缺少 Prisma CLI：${prismaCliPath}。请重新生成部署包。`);
    return 1;
  }

  console.log('[ldpass] 正在同步数据库结构。');
  const result = await runPrismaPush({
    args: [prismaCliPath, 'db', 'push', '--schema', schemaPath],
    cwd: databasePackageDir,
    env: {
      ...process.env,
      RUST_LOG: process.env.LDPASS_PRISMA_RUST_LOG || 'debug',
      PRISMA_SCHEMA_ENGINE_LOG_LEVEL: process.env.PRISMA_SCHEMA_ENGINE_LOG_LEVEL || 'info',
    },
  });

  if (result.status === 0) {
    console.log('[ldpass] 数据库结构同步完成。');
    return 0;
  }

  console.error('[ldpass] 数据库结构同步失败，已停止启动。');
  if (result.error) {
    console.error(result.error.message);
  }
  return result.status ?? 1;
}

function runPrismaPush({ args, cwd, env }) {
  return new Promise((resolve) => {
    try {
      const child = spawn(process.execPath, args, {
        cwd,
        env,
        stdio: 'inherit',
      });
      child.once('error', (error) => {
        resolve({ status: 1, error });
      });
      child.once('close', (code) => {
        resolve({ status: code ?? 1 });
      });
    } catch (error) {
      resolve({ status: 1, error });
    }
  });
}
