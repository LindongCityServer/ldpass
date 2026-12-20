import { randomBytes, randomUUID } from 'node:crypto';
import type { IpRegion, UserStatus } from '@ldpass/contracts';
import { Prisma } from '@ldpass/database';
import type { EventBus } from '@ldpass/event-bus';
import { EVENT_BUS } from '@ldpass/event-bus';
import { Inject, Injectable, Logger, ServiceUnavailableException } from '../../framework.js';
import { IpRegionService } from '../../shared/auth/ip-region.service.js';
import { createPasswordlessHash } from '../../shared/auth/password-state.js';
import { SessionAuthService } from '../../shared/auth/session-auth.service.js';
import {
  readClientIp,
  type ApiRequestLike,
  type ApiResponseLike,
} from '../../shared/auth/request-context.js';
import { readSecretValue } from '../../shared/auth/secret-config.js';
import { PrismaService } from '../../shared/database/prisma.service.js';
import {
  QQ_CONNECT_AUTHORIZE_ENDPOINT,
  QQ_CONNECT_OPENID_ENDPOINT,
  QQ_CONNECT_REQUEST_TIMEOUT_MS,
  QQ_CONNECT_SCOPE,
  QQ_CONNECT_TOKEN_ENDPOINT,
  QQ_CONNECT_USER_INFO_ENDPOINT,
  isQqConnectConfigured,
  readQqConnectConfig,
  type QqConnectConfig,
} from './qq-connect.config.js';
import {
  QQ_CONNECT_STATE_COOKIE,
  createQqConnectState,
  isSameQqConnectState,
  normalizeQqConnectOrigin,
  normalizeQqConnectRedirectPath,
  readCookieValue,
  readQqConnectState,
  serializeQqConnectStateCookie,
} from './qq-connect-state.js';

export interface QqConnectStatus {
  enabled: boolean;
}

export type QqConnectRejectionReason =
  | 'disabled'
  | 'state'
  | 'denied'
  | 'failed'
  | 'conflict'
  | 'inactive'
  | 'unavailable';

export type QqConnectAuthorizationStart = {
  authorizeUrl: string;
  stateCookie: string;
};

export type QqConnectCallbackResult =
  | { kind: 'login'; redirectPath: string; created: boolean }
  | { kind: 'bound'; redirectPath: string }
  | { kind: 'rejected'; reason: QqConnectRejectionReason; originPath: string };

export interface QqConnectCallbackInput {
  request: ApiRequestLike;
  response: ApiResponseLike;
  code?: string;
  state?: string;
  error?: string;
}

interface QqConnectProfile {
  nickname: string | null;
  avatarUrl: string | null;
}

@Injectable()
export class QqConnectService {
  private readonly logger = new Logger('QqConnectService');

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessionAuth: SessionAuthService,
    private readonly ipRegion: IpRegionService,
    @Inject(EVENT_BUS) private readonly eventBus: EventBus,
  ) {}

  readStatus(): QqConnectStatus {
    return { enabled: isQqConnectConfigured() };
  }

  /**
   * 生成 QQ 互联授权跳转地址与配套的 state Cookie。
   */
  createAuthorization(
    request: ApiRequestLike,
    rawRedirectPath: string | undefined,
    rawOriginPath: string | undefined,
  ): QqConnectAuthorizationStart {
    const config = readQqConnectConfig(request);

    if (!config) {
      throw new ServiceUnavailableException('QQ 登录尚未配置，请联系管理员。');
    }

    const { state, cookieValue } = createQqConnectState(
      this.readStateSecret(),
      normalizeQqConnectRedirectPath(rawRedirectPath),
      normalizeQqConnectOrigin(rawOriginPath),
    );
    const authorizeUrl = new URL(QQ_CONNECT_AUTHORIZE_ENDPOINT);
    authorizeUrl.searchParams.set('response_type', 'code');
    authorizeUrl.searchParams.set('client_id', config.appId);
    authorizeUrl.searchParams.set('redirect_uri', config.redirectUri);
    authorizeUrl.searchParams.set('state', state);
    authorizeUrl.searchParams.set('scope', QQ_CONNECT_SCOPE);
    authorizeUrl.searchParams.set('display', 'pc');

    return {
      authorizeUrl: authorizeUrl.toString(),
      stateCookie: serializeQqConnectStateCookie(request, cookieValue),
    };
  }

  /**
   * 处理 QQ 互联回调：校验 state → 换 access_token → 取 openid → 绑定或登录。
   *
   * 预期内的失败不会抛异常，而是返回 rejected，由控制器跳回登录页并带上提示码。
   */
  async completeAuthorization(input: QqConnectCallbackInput): Promise<QqConnectCallbackResult> {
    const config = readQqConnectConfig(input.request);
    const statePayload = readQqConnectState(
      this.readStateSecret(),
      readCookieValue(input.request, QQ_CONNECT_STATE_COOKIE),
    );
    const originPath = statePayload?.originPath ?? '/login';

    if (!config) {
      return { kind: 'rejected', reason: 'disabled', originPath };
    }

    if (input.error) {
      return { kind: 'rejected', reason: 'denied', originPath };
    }

    if (!statePayload) {
      return { kind: 'rejected', reason: 'state', originPath };
    }

    if (!isSameQqConnectState(statePayload.state, input.state)) {
      return { kind: 'rejected', reason: 'state', originPath };
    }

    if (!input.code) {
      return { kind: 'rejected', reason: 'state', originPath };
    }

    try {
      const accessToken = await this.exchangeAuthorizationCode(config, input.code);
      const identity = await this.fetchOpenId(config, accessToken);
      const profile = await this.fetchProfile(config, accessToken, identity.openId);

      return await this.resolveAccount({
        request: input.request,
        response: input.response,
        openId: identity.openId,
        unionId: identity.unionId,
        profile,
        redirectPath: normalizeQqConnectRedirectPath(statePayload.redirectPath),
        originPath,
      });
    } catch (error) {
      this.logger.warn(
        `QQ 登录回调处理失败：${error instanceof Error ? error.message : String(error)}`,
      );

      return { kind: 'rejected', reason: 'failed', originPath };
    }
  }

  private async resolveAccount(input: {
    request: ApiRequestLike;
    response: ApiResponseLike;
    openId: string;
    unionId: string | null;
    profile: QqConnectProfile;
    redirectPath: string;
    originPath: string;
  }): Promise<QqConnectCallbackResult> {
    const binding = await this.prisma.qqConnectBinding.findUnique({
      where: { openId: input.openId },
    });

    if (binding) {
      const user = await this.prisma.user.findUnique({ where: { id: binding.userId } });

      if (!user || user.status === 'Deleted') {
        return { kind: 'rejected', reason: 'unavailable', originPath: input.originPath };
      }

      await this.prisma.qqConnectBinding.update({
        where: { id: binding.id },
        data: {
          lastLoginAt: new Date(),
          nickname: input.profile.nickname ?? binding.nickname,
          avatarUrl: input.profile.avatarUrl ?? binding.avatarUrl,
          unionId: input.unionId ?? binding.unionId,
        },
      });
      await this.sessionAuth.createSession(user.id, input.request, input.response);
      await this.publishLoggedIn(user.id, user.status);

      return { kind: 'login', redirectPath: input.redirectPath, created: false };
    }

    const currentSession = await this.sessionAuth.getCurrentSession(input.request);

    if (!currentSession) {
      // 一键开通：QQ 互联规范要求「输入 QQ 账号并登录后享有与注册用户同等权限」，
      // 因此未绑定的 QQ 不再跳回登录页，而是自动开一个待审核账户并直接登录。
      const provisioned = await this.provisionAccount(input);
      await this.sessionAuth.createSession(provisioned.userId, input.request, input.response);
      await this.publishLoggedIn(provisioned.userId, provisioned.status);

      return { kind: 'login', redirectPath: input.redirectPath, created: true };
    }

    if (currentSession.user.status !== 'Active') {
      return { kind: 'rejected', reason: 'inactive', originPath: input.originPath };
    }

    try {
      await this.prisma.qqConnectBinding.create({
        data: {
          userId: currentSession.user.id,
          openId: input.openId,
          unionId: input.unionId,
          nickname: input.profile.nickname,
          avatarUrl: input.profile.avatarUrl,
          lastLoginAt: new Date(),
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        return { kind: 'rejected', reason: 'conflict', originPath: input.originPath };
      }

      throw error;
    }

    return { kind: 'bound', redirectPath: input.redirectPath };
  }

  /**
   * 为首次通过 QQ 登录的用户自动开通账户。
   *
   * 状态沿用站内注册的 PendingReview，管理员仍可在后台审核；
   * 自动生成的邮箱是不可投递的占位地址，密码哈希用一个随机串生成，因此不能用密码登录。
   */
  private async provisionAccount(input: {
    request: ApiRequestLike;
    openId: string;
    unionId: string | null;
    profile: QqConnectProfile;
  }): Promise<{ userId: string; status: UserStatus }> {
    const registrationIp = readClientIp(input.request);
    const registrationIpRegion = await this.ipRegion.resolve(registrationIp);
    const passwordHash = createPasswordlessHash();
    const reviewInfo = '通过 QQ 登录自动开通，等待管理员审核';

    for (let attempt = 0; attempt < 5; attempt += 1) {
      let createdUserId: string | null = null;

      try {
        const user = await this.prisma.user.create({
          data: {
            username: createQqUsername(input.profile.nickname),
            email: createQqEmail(),
            passwordHash,
            status: 'PendingReview',
            reviewInfo,
            registrationIp,
            registrationIpRegion: toIpRegionJson(registrationIpRegion),
            ...(input.profile.avatarUrl ? { avatarUrl: input.profile.avatarUrl } : {}),
          },
        });
        createdUserId = user.id;

        try {
          await this.prisma.qqConnectBinding.create({
            data: {
              userId: user.id,
              openId: input.openId,
              unionId: input.unionId,
              nickname: input.profile.nickname,
              avatarUrl: input.profile.avatarUrl,
              lastLoginAt: new Date(),
            },
          });
        } catch (error) {
          if (!isUniqueViolation(error)) {
            throw error;
          }

          // 并发场景：另一个回调抢先绑定了同一个 openid，撤销刚建的账号并沿用已有绑定。
          await this.prisma.user
            .delete({ where: { id: user.id } })
            .catch(() => undefined);
          const existing = await this.prisma.qqConnectBinding.findUnique({
            where: { openId: input.openId },
          });
          const boundUser = existing
            ? await this.prisma.user.findUnique({ where: { id: existing.userId } })
            : null;

          if (boundUser && boundUser.status !== 'Deleted') {
            return { userId: boundUser.id, status: boundUser.status };
          }

          throw error;
        }

        await this.eventBus.publish({
          type: 'UserRegistrationSubmitted',
          eventId: randomUUID(),
          occurredAt: new Date().toISOString(),
          actorType: 'user',
          actorId: user.id,
          payload: {
            userId: user.id,
            username: user.username,
            email: user.email,
            reviewInfo,
            registrationIp,
            ipRegion: registrationIpRegion,
            reviewMode: 'admin_review',
          },
        });

        return { userId: user.id, status: user.status };
      } catch (error) {
        if (!isUniqueViolation(error) || attempt === 4) {
          throw error;
        }

        if (createdUserId) {
          throw error;
        }
      }
    }

    throw new Error('多次尝试后仍无法创建 QQ 登录账户。');
  }

  async readBinding(userId: string): Promise<{
    binding: {
      nickname: string | null;
      avatarUrl: string | null;
      createdAt: string;
      lastLoginAt: string | null;
    } | null;
  }> {
    const binding = await this.prisma.qqConnectBinding.findFirst({
      where: { userId },
      orderBy: { createdAt: 'asc' },
    });

    if (!binding) {
      return { binding: null };
    }

    return {
      binding: {
        nickname: binding.nickname,
        avatarUrl: binding.avatarUrl,
        createdAt: binding.createdAt.toISOString(),
        lastLoginAt: binding.lastLoginAt?.toISOString() ?? null,
      },
    };
  }

  async unlinkBinding(userId: string): Promise<{ unlinked: boolean }> {
    const result = await this.prisma.qqConnectBinding.deleteMany({ where: { userId } });

    return { unlinked: result.count > 0 };
  }

  private async exchangeAuthorizationCode(
    config: QqConnectConfig,
    code: string,
  ): Promise<string> {
    const url = new URL(QQ_CONNECT_TOKEN_ENDPOINT);
    url.searchParams.set('grant_type', 'authorization_code');
    url.searchParams.set('client_id', config.appId);
    url.searchParams.set('client_secret', config.appKey);
    url.searchParams.set('code', code);
    url.searchParams.set('redirect_uri', config.redirectUri);
    url.searchParams.set('fmt', 'json');

    const payload = await this.requestQqJson(url);
    const accessToken = readTrimmedString(payload.access_token);

    if (!accessToken) {
      throw new Error('QQ 未返回 access_token。');
    }

    return accessToken;
  }

  private async fetchOpenId(
    config: QqConnectConfig,
    accessToken: string,
  ): Promise<{ openId: string; unionId: string | null }> {
    const url = new URL(QQ_CONNECT_OPENID_ENDPOINT);
    url.searchParams.set('access_token', accessToken);
    url.searchParams.set('fmt', 'json');

    const payload = await this.requestQqJson(url);
    const openId = readTrimmedString(payload.openid);
    const clientId = readTrimmedString(payload.client_id);

    if (!openId) {
      throw new Error('QQ 未返回 openid。');
    }

    // 防止用另一个 appid 的 access_token 混进来。
    if (clientId && clientId !== config.appId) {
      throw new Error('QQ 返回的 client_id 与当前应用不一致。');
    }

    return { openId, unionId: readTrimmedString(payload.unionid) ?? null };
  }

  /**
   * 昵称与头像只是展示快照，接口失败（例如未开通对应权限）不应阻断登录。
   */
  private async fetchProfile(
    config: QqConnectConfig,
    accessToken: string,
    openId: string,
  ): Promise<QqConnectProfile> {
    const url = new URL(QQ_CONNECT_USER_INFO_ENDPOINT);
    url.searchParams.set('access_token', accessToken);
    url.searchParams.set('oauth_consumer_key', config.appId);
    url.searchParams.set('openid', openId);
    url.searchParams.set('fmt', 'json');

    try {
      const payload = await this.requestQqJson(url);

      if (payload.ret !== 0 && payload.ret !== '0') {
        return { nickname: null, avatarUrl: null };
      }

      const nickname = readTrimmedString(payload.nickname)?.slice(0, 64) ?? null;
      const avatarUrl =
        readTrimmedString(payload.figureurl_qq_2)?.slice(0, 500) ??
        readTrimmedString(payload.figureurl_qq_1)?.slice(0, 500) ??
        null;

      return { nickname, avatarUrl };
    } catch (error) {
      this.logger.warn(
        `读取 QQ 用户资料失败（不影响登录）：${error instanceof Error ? error.message : String(error)}`,
      );

      return { nickname: null, avatarUrl: null };
    }
  }

  private async requestQqJson(url: URL): Promise<Record<string, unknown>> {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(QQ_CONNECT_REQUEST_TIMEOUT_MS),
      headers: {
        Accept: 'application/json',
      },
    });
    const body = await response.text();
    const payload = parseQqPayload(body);

    if (!payload) {
      throw new Error(`QQ 接口返回了无法解析的响应（HTTP ${response.status}）。`);
    }

    if (payload.error !== undefined && payload.error !== null) {
      throw new Error(
        `QQ 接口返回错误：${String(payload.error)} ${String(payload.error_description ?? '')}`.trim(),
      );
    }

    return payload;
  }

  private readStateSecret(): string {
    const secret = readSecretValue('SESSION_SECRET');

    if (!secret) {
      throw new ServiceUnavailableException('缺少 SESSION_SECRET，无法签名 QQ 登录 state。');
    }

    return secret;
  }

  private async publishLoggedIn(userId: string, accountStatus: UserStatus): Promise<void> {
    await this.eventBus.publish({
      type: 'UserLoggedIn',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: 'user',
      actorId: userId,
      payload: {
        userId,
        accountStatus,
        restricted: accountStatus !== 'Active',
      },
    });
  }
}

function createQqUsername(nickname: string | null): string {
  const sanitized = (nickname ?? '')
    .replace(/[^\p{L}\p{N}_-]/gu, '')
    .slice(0, 16);
  const prefix = sanitized.length >= 2 ? sanitized : 'QQ用户';

  return `${prefix}_${randomBytes(2).toString('hex')}`;
}

function createQqEmail(): string {
  // ldpass.local 是不可投递的占位域名，避免把用户引到一个并不存在的邮箱。
  return `qq-${randomBytes(8).toString('hex')}@ldpass.local`;
}

function toIpRegionJson(region: IpRegion): Prisma.InputJsonObject {
  return {
    source: region.source,
    ...(region.country ? { country: region.country } : {}),
    ...(region.provinceOrState ? { provinceOrState: region.provinceOrState } : {}),
    ...(region.city ? { city: region.city } : {}),
    ...(region.address ? { address: region.address } : {}),
  };
}

/**
 * QQ 部分接口会返回 `callback( {...} );` 包装（例如授权页 /me 的默认格式），
 * 这里只截取 JSON 主体，既兼容纯 JSON 也兼容 JSONP。
 */
function parseQqPayload(body: string): Record<string, unknown> | null {
  const trimmed = body.trim();
  const startIndex = trimmed.indexOf('{');
  const endIndex = trimmed.lastIndexOf('}');

  if (startIndex < 0 || endIndex <= startIndex) {
    return null;
  }

  try {
    const parsed = JSON.parse(trimmed.slice(startIndex, endIndex + 1)) as unknown;

    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function readTrimmedString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
