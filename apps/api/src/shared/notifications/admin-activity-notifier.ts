import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

/**
 * 管理后台动态提醒：把“新进入待审核 / 待处理队列”的动态 POST 给
 * 雨城通 QQ 机器人的 `/admin-activity` 接口（或转发到该接口的 HTTPS relay）。
 *
 * 与部署运维提醒一样是旁路能力：未配置、relay 不可达、超时或非 2xx 都只记录
 * 日志，不阻断业务请求，也不改变业务写入结果。
 *
 * 请求体字段与 QQ 机器人 `admin-activity.mjs` 的 `normalizeAdminActivity`
 * 保持一致：eventId / category / title / detail / actorType / occurredAt。
 */

export const ADMIN_ACTIVITY_CATEGORIES = [
  'user',
  'provider',
  'template',
  'ticket',
  'dispute',
  'storage',
] as const;

export type AdminActivityCategory = (typeof ADMIN_ACTIVITY_CATEGORIES)[number];

export type AdminActivityActorType = 'user' | 'provider' | 'admin' | 'system';

export interface AdminActivityNotificationPayload {
  eventId: string;
  category: AdminActivityCategory;
  title: string;
  detail?: string;
  actorType?: AdminActivityActorType;
  occurredAt: string;
}

export interface AdminActivityNotifyConfig {
  enabled: boolean;
  url: string;
  token: string;
  timeoutMs: number;
  missing: string[];
  tokenFileError: string;
}

const DEFAULT_TIMEOUT_MS = 7000;
const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 15000;
const MAX_TITLE_LENGTH = 120;
const MAX_DETAIL_LENGTH = 200;
const USER_AGENT = 'ldpass-admin-activity/1.0';

export function loadAdminActivityNotifyConfig(
  env: NodeJS.ProcessEnv = process.env,
): AdminActivityNotifyConfig {
  const enabledRaw = String(env.YCT_QQ_BOT_ADMIN_ACTIVITY_ENABLED ?? '')
    .trim()
    .toLowerCase();
  const explicitlyDisabled = ['0', 'false', 'off', 'no', 'disabled'].includes(enabledRaw);
  const explicitEnabled = ['1', 'true', 'on', 'yes', 'enabled'].includes(enabledRaw);
  const enabled = explicitlyDisabled ? false : enabledRaw ? explicitEnabled : true;

  const url = String(env.YCT_QQ_BOT_ADMIN_ACTIVITY_URL ?? '').trim();
  let token = String(env.YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN ?? '').trim();
  let tokenFileError = '';
  const tokenFile = String(env.YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN_FILE ?? '').trim();

  if (!token && tokenFile) {
    try {
      const tokenPath = isAbsolute(tokenFile) ? tokenFile : resolve(process.cwd(), tokenFile);
      token = readFileSync(tokenPath, 'utf8').trim();
    } catch (error) {
      tokenFileError = isReadErrorCode(error) ?? 'read_error';
    }
  }

  const missing: string[] = [];
  if (!url) {
    missing.push('YCT_QQ_BOT_ADMIN_ACTIVITY_URL');
  }
  if (!token) {
    missing.push(
      tokenFile
        ? 'YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN_FILE（或文件内容为空）'
        : 'YCT_QQ_BOT_ADMIN_ACTIVITY_TOKEN',
    );
  }

  return {
    enabled,
    url,
    token,
    timeoutMs: parseBoundedInt(
      env.YCT_QQ_BOT_ADMIN_ACTIVITY_TIMEOUT_MS,
      DEFAULT_TIMEOUT_MS,
      MIN_TIMEOUT_MS,
      MAX_TIMEOUT_MS,
    ),
    missing,
    tokenFileError,
  };
}

export function truncateNotificationText(value: string, maxLength: number): string {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const characters = Array.from(text);
  return characters.length > maxLength ? `${characters.slice(0, maxLength - 1).join('')}…` : text;
}

export function normalizeAdminActivityPayload(
  payload: AdminActivityNotificationPayload,
): AdminActivityNotificationPayload {
  const title = truncateNotificationText(payload.title, MAX_TITLE_LENGTH);
  const detail = payload.detail ? truncateNotificationText(payload.detail, MAX_DETAIL_LENGTH) : '';
  return {
    eventId: payload.eventId,
    category: payload.category,
    title,
    ...(detail ? { detail } : {}),
    ...(payload.actorType ? { actorType: payload.actorType } : {}),
    occurredAt: payload.occurredAt,
  };
}

export type AdminActivitySendResult =
  | {
      ok: true;
      skipped: false;
      status: number;
      sent?: number;
      duplicate?: boolean;
    }
  | {
      ok: true;
      skipped: true;
      reason: 'disabled' | 'not_configured' | 'invalid_url';
    }
  | {
      ok: false;
      skipped: false;
      status?: number;
      error: string;
    };

export async function sendAdminActivityNotification(
  payload: AdminActivityNotificationPayload,
  options: {
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
    logger?: Pick<Console, 'info' | 'warn'>;
  } = {},
): Promise<AdminActivitySendResult> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const logger = options.logger ?? console;
  const config = loadAdminActivityNotifyConfig(env);

  if (!config.enabled) {
    return { ok: true, skipped: true, reason: 'disabled' };
  }
  if (!config.url || !config.token) {
    const fileHint = config.tokenFileError
      ? `（读取 token 文件失败：${config.tokenFileError}）`
      : '';
    logger.info(
      `[admin-activity] 未配置 ${config.missing.join(' / ') || 'relay 地址或 token'}${fileHint}，跳过后台动态提醒。`,
    );
    return { ok: true, skipped: true, reason: 'not_configured' };
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(config.url);
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      throw new Error('protocol');
    }
  } catch {
    logger.warn('[admin-activity] YCT_QQ_BOT_ADMIN_ACTIVITY_URL 无效，跳过后台动态提醒。');
    return { ok: true, skipped: true, reason: 'invalid_url' };
  }
  if (parsedUrl.protocol !== 'https:' && !isLoopbackHostname(parsedUrl.hostname)) {
    logger.warn('[admin-activity] relay 地址不是 HTTPS，仅建议本地回环或内网联调时使用。');
  }

  const payloadToSend = normalizeAdminActivityPayload(payload);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);

  try {
    const response = await fetchImpl(parsedUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify(payloadToSend),
      signal: controller.signal,
      redirect: 'error',
    });
    const responseText = (await response.text()).slice(0, 16 * 1024);
    const body = parseJsonObject(responseText);

    if (!response.ok) {
      logger.warn(
        `[admin-activity] 发送失败（HTTP ${response.status}）：eventId=${payloadToSend.eventId} category=${payloadToSend.category}`,
      );
      return {
        ok: false,
        skipped: false,
        status: response.status,
        error: `HTTP ${response.status}`,
      };
    }

    const sent = readInteger(body?.sent);
    logger.info(
      `[admin-activity] 已发送 eventId=${payloadToSend.eventId} category=${payloadToSend.category} sent=${sent ?? '?'}`,
    );
    return {
      ok: true,
      skipped: false,
      status: response.status,
      ...(sent !== undefined ? { sent } : {}),
      ...(body?.duplicate === true ? { duplicate: true } : {}),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : '发送失败';
    logger.warn(
      `[admin-activity] 发送失败：eventId=${payloadToSend.eventId} ${
        error instanceof Error && error.name === 'AbortError'
          ? `请求超时（${config.timeoutMs}ms）`
          : message
      }`,
    );
    return {
      ok: false,
      skipped: false,
      error: error instanceof Error && error.name === 'AbortError' ? 'timeout' : message,
    };
  } finally {
    clearTimeout(timer);
  }
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function readInteger(value: unknown): number | undefined {
  return Number.isInteger(value) ? (value as number) : undefined;
}

function isReadErrorCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

function parseBoundedInt(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, parsed));
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '0.0.0.0' ||
    normalized === '::1' ||
    normalized === '[::1]'
  );
}
