import { isLoopbackHostname } from './local-dev-admin.js';

/**
 * 本机开发「管理员 Token 登录」的生产端校验。
 *
 * 目的：本机开发环境无法方便地拿到生产管理员密码/PIN 时，用生产端已有的
 * 个人管理员 Token（`ldpass_admin_...`）在本地换取 Token Owner 的管理员会话。
 * 这里只做只读 GET：调用生产 `GET /api/admin/api-tokens`，复用生产端的
 * 管理员 Token 校验并读取 `viewer`（Token Owner 当前管理员身份）。
 *
 * 约束：仅本地开发端点调用；Token 只放在 Authorization 头，不写日志/URL；
 * 默认只允许 https（回环地址允许 http 方便测试/mock）；不跟随重定向，避免
 * Token 被重定向到其他主机。认证失败与网络/配置失败分开返回，便于本地登录
 * 页给出“Token 无效”或“无法连接生产端”的准确提示。
 */
export type RemoteAdminTokenVerifyReason = 'invalid' | 'forbidden' | 'not_personal' | 'unreachable';

export interface RemoteAdminTokenViewer {
  userId: string;
  username: string;
  email?: string;
  role: 'admin' | 'super_admin';
  serverAccountName?: string;
  serverAccountVerified?: boolean;
}

export type RemoteAdminTokenVerifyResult =
  | { ok: true; viewer: RemoteAdminTokenViewer }
  | { ok: false; reason: RemoteAdminTokenVerifyReason };

export async function verifyRemoteAdminToken(input: {
  token: string;
  baseUrl: string;
  timeoutMs: number;
}): Promise<RemoteAdminTokenVerifyResult> {
  const base = normalizeVerifyBaseUrl(input.baseUrl);
  if (!base) {
    return { ok: false, reason: 'unreachable' };
  }

  const response = await fetchAdminJson(
    `${base}/api/admin/api-tokens`,
    input.token,
    input.timeoutMs,
  );
  if (response.kind === 'network') {
    return { ok: false, reason: 'unreachable' };
  }
  if (response.status === 401) {
    return { ok: false, reason: 'invalid' };
  }
  if (response.status === 403) {
    return { ok: false, reason: 'forbidden' };
  }
  if (response.status !== 200) {
    return { ok: false, reason: 'unreachable' };
  }

  // 兼容尚未返回 viewer 的旧构建：当前 Token 必然在该管理员自己的 Token
  // 列表里，摘要中的 owner* 字段与该 Token 的创建者一致。
  const viewer = readViewer(response.payload) ?? readViewerFromItems(response.payload);
  if (!viewer) {
    return { ok: false, reason: 'unreachable' };
  }
  if (viewer.userId === 'remote-admin-api' || viewer.username === '远程管理接口') {
    return { ok: false, reason: 'not_personal' };
  }

  return { ok: true, viewer };
}

type AdminJsonResponse =
  | { kind: 'response'; status: number; payload: unknown }
  | { kind: 'network' };

async function fetchAdminJson(
  url: string,
  token: string,
  timeoutMs: number,
): Promise<AdminJsonResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(500, timeoutMs));
  try {
    const response = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      redirect: 'error',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        'Cache-Control': 'no-store',
      },
      signal: controller.signal,
    });
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = undefined;
    }
    return { kind: 'response', status: response.status, payload };
  } catch {
    return { kind: 'network' };
  } finally {
    clearTimeout(timer);
  }
}

function normalizeVerifyBaseUrl(raw: string): string | undefined {
  try {
    const url = new URL(raw.trim());
    if (url.username || url.password || url.search || url.hash) {
      return undefined;
    }
    // 生产 Token 只应发往 HTTPS；回环地址允许 http 方便本地测试/mock。
    if (
      url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && isLoopbackHostname(url.hostname))
    ) {
      return undefined;
    }
    if (url.pathname !== '' && url.pathname !== '/') {
      return undefined;
    }
    return url.origin;
  } catch {
    return undefined;
  }
}

function readViewer(payload: unknown): RemoteAdminTokenViewer | undefined {
  if (!isRecord(payload) || !isRecord(payload.viewer)) {
    return undefined;
  }
  const viewer = payload.viewer;
  const userId = readText(viewer.userId) ?? readText(viewer.ldpassUserId);
  const username = readText(viewer.username);
  const role = viewer.role;
  if (!userId || !username || (role !== 'admin' && role !== 'super_admin')) {
    return undefined;
  }
  const email = readText(viewer.email);
  const serverAccountName = readText(viewer.serverAccountName);
  return {
    userId,
    username,
    role,
    ...(email ? { email } : {}),
    ...(serverAccountName ? { serverAccountName } : {}),
    ...(typeof viewer.serverAccountVerified === 'boolean'
      ? { serverAccountVerified: viewer.serverAccountVerified }
      : {}),
  };
}

function readViewerFromItems(payload: unknown): RemoteAdminTokenViewer | undefined {
  if (!isRecord(payload) || !Array.isArray(payload.items)) {
    return undefined;
  }
  for (const item of payload.items) {
    if (!isRecord(item)) continue;
    const userId = readText(item.ownerUserId) ?? readText(item.ownerLdpassUserId);
    const username = readText(item.ownerUsername);
    const role = item.ownerRole;
    if (userId && username && (role === 'admin' || role === 'super_admin')) {
      return { userId, username, role };
    }
  }
  return undefined;
}

function readText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
