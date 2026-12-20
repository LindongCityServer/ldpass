import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  loadAdminActivityNotifyConfig,
  sendAdminActivityNotification,
  type AdminActivityNotificationPayload,
  type AdminActivitySendResult,
} from './admin-activity-notifier.js';

/**
 * 管理后台动态提醒的本地待发送队列。
 *
 * 与雨城通网页端相同：先落本地队列再尝试发送，relay 暂时不可用时不会让提醒
 * 永久丢失；成功或明确请求非法时移出队列，网络/超时/401/403/429/5xx 保留重试。
 * 文件默认放在 <cwd>/.ldpass-admin-activity/pending-notifications.json。
 */

export interface QueuedAdminActivityNotification {
  id: string;
  payload: AdminActivityNotificationPayload;
  attempts: number;
  createdAt: string;
  updatedAt: string;
  lastAttemptAt?: string;
  lastError?: string;
}

interface AdminActivityNotificationSnapshot {
  version: 1;
  items: QueuedAdminActivityNotification[];
}

const DEFAULT_STATE_DIR_NAME = '.ldpass-admin-activity';
const STORE_FILE_NAME = 'pending-notifications.json';
const MAX_QUEUE_ITEMS = 200;
const MAX_FLUSH_ITEMS = 20;
const MAX_ERROR_LENGTH = 200;

/** 同一进程内的队列读写串行化，避免入队、发送和清理互相覆盖。 */
let operationQueue: Promise<unknown> = Promise.resolve();

function runExclusive<T>(task: () => Promise<T>): Promise<T> {
  const next = operationQueue.then(task, task);
  operationQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export async function enqueueAdminActivityNotification(
  payload: AdminActivityNotificationPayload,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ item: QueuedAdminActivityNotification; added: boolean }> {
  return runExclusive(async () => {
    const snapshot = await readSnapshot(env);
    const existing = snapshot.items.find((item) => item.id === payload.eventId);
    if (existing) {
      return { item: existing, added: false };
    }

    const now = new Date().toISOString();
    const item: QueuedAdminActivityNotification = {
      id: payload.eventId,
      payload,
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    };
    const items = [...snapshot.items, item].slice(-MAX_QUEUE_ITEMS);
    await writeSnapshot({ version: 1, items }, env);
    return { item, added: true };
  });
}

export async function notifyAdminActivity(
  payload: AdminActivityNotificationPayload,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ queued: boolean; sent: number; failed: number }> {
  if (!isAdminActivityNotificationConfigured(env)) {
    return { queued: false, sent: 0, failed: 0 };
  }

  try {
    await enqueueAdminActivityNotification(payload, env);
  } catch (error) {
    // 队列不可写时仍直接尝试一次，保证 best-effort 提醒不被本地磁盘问题阻断。
    console.warn(
      `[admin-activity] 写入本地队列失败，改为直接发送：${payload.eventId}（${
        error instanceof Error ? error.message : '未知错误'
      }）`,
    );
    const result = await sendAdminActivityNotification(payload, { env });
    return {
      queued: false,
      sent: result.ok && !result.skipped && (result.sent ?? (result.duplicate ? 0 : 1)) > 0 ? 1 : 0,
      failed: result.ok ? 0 : 1,
    };
  }

  try {
    return { queued: true, ...(await flushAdminActivityNotifications({ env })) };
  } catch (error) {
    console.warn(
      `[admin-activity] 发送队列失败，保留待重试：${payload.eventId}（${
        error instanceof Error ? error.message : '未知错误'
      }）`,
    );
    return { queued: true, sent: 0, failed: 1 };
  }
}

export async function flushAdminActivityNotifications(
  input: { env?: NodeJS.ProcessEnv; limit?: number } = {},
): Promise<{ processed: number; sent: number; failed: number }> {
  const env = input.env ?? process.env;
  if (!isAdminActivityNotificationConfigured(env)) {
    return { processed: 0, sent: 0, failed: 0 };
  }

  return runExclusive(() => flushNow(env, input.limit));
}

async function flushNow(
  env: NodeJS.ProcessEnv,
  requestedLimit?: number,
): Promise<{ processed: number; sent: number; failed: number }> {
  const limit = Math.min(Math.max(requestedLimit ?? MAX_FLUSH_ITEMS, 1), 100);
  const snapshot = await readSnapshot(env);
  const items = snapshot.items
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    .slice(0, limit);
  let sent = 0;
  let failed = 0;

  for (const item of items) {
    const result = await sendAdminActivityNotification(item.payload, { env });
    if (result.ok && !result.skipped) {
      await removeItem(item.id, env);
      sent += 1;
      continue;
    }

    if (result.ok && result.skipped) {
      // URL/开关/配置问题不是单条消息的错，队列保留等待配置修正。
      failed += 1;
      continue;
    }

    if (shouldDrop(result)) {
      await removeItem(item.id, env);
      console.warn(
        `[admin-activity] relay 拒绝了后台动态提醒（HTTP ${result.status}），已丢弃：${item.payload.eventId}`,
      );
      failed += 1;
      continue;
    }

    await markFailed(item.id, result.error ?? `HTTP ${result.status ?? '?'}`, env);
    failed += 1;
  }

  return { processed: items.length, sent, failed };
}

function shouldDrop(result: Extract<AdminActivitySendResult, { ok: false }>): boolean {
  if (result.status === undefined) {
    return false;
  }
  return ![401, 403, 408, 429].includes(result.status) && result.status < 500;
}

export function isAdminActivityNotificationConfigured(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const config = loadAdminActivityNotifyConfig(env);
  if (!config.enabled || !config.url || !config.token) {
    return false;
  }
  try {
    const url = new URL(config.url);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

export async function listQueuedAdminActivityNotifications(
  env: NodeJS.ProcessEnv = process.env,
): Promise<QueuedAdminActivityNotification[]> {
  return (await readSnapshot(env)).items;
}

async function removeItem(id: string, env: NodeJS.ProcessEnv): Promise<void> {
  const snapshot = await readSnapshot(env);
  const items = snapshot.items.filter((item) => item.id !== id);
  if (items.length !== snapshot.items.length) {
    await writeSnapshot({ version: 1, items }, env);
  }
}

async function markFailed(id: string, errorMessage: string, env: NodeJS.ProcessEnv): Promise<void> {
  const snapshot = await readSnapshot(env);
  const now = new Date().toISOString();
  const items = snapshot.items.map((item) =>
    item.id === id
      ? {
          ...item,
          attempts: item.attempts + 1,
          lastAttemptAt: now,
          lastError: errorMessage.slice(0, MAX_ERROR_LENGTH),
          updatedAt: now,
        }
      : item,
  );
  await writeSnapshot({ version: 1, items }, env);
}

async function readSnapshot(env: NodeJS.ProcessEnv): Promise<AdminActivityNotificationSnapshot> {
  try {
    const source = await readFile(resolveStorePath(env), 'utf8');
    const parsed = JSON.parse(source) as Partial<AdminActivityNotificationSnapshot>;
    return {
      version: 1,
      items: Array.isArray(parsed.items)
        ? parsed.items.filter((item): item is QueuedAdminActivityNotification =>
            Boolean(
              item &&
              typeof item === 'object' &&
              typeof item.id === 'string' &&
              item.payload &&
              typeof item.payload.eventId === 'string',
            ),
          )
        : [],
    };
  } catch {
    return { version: 1, items: [] };
  }
}

async function writeSnapshot(
  snapshot: AdminActivityNotificationSnapshot,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const storePath = resolveStorePath(env);
  await mkdir(path.dirname(storePath), { recursive: true });
  const temporary = `${storePath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2)}.tmp`;
  await writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  try {
    await rename(temporary, storePath);
  } catch {
    await rm(storePath, { force: true });
    await rename(temporary, storePath);
  }
}

function resolveStorePath(env: NodeJS.ProcessEnv): string {
  const configured = String(env.LDPASS_ADMIN_ACTIVITY_STATE_DIR ?? '').trim();
  const stateDir = configured
    ? path.isAbsolute(configured)
      ? configured
      : path.join(process.cwd(), configured)
    : path.join(process.cwd(), DEFAULT_STATE_DIR_NAME);
  return path.join(stateDir, STORE_FILE_NAME);
}
