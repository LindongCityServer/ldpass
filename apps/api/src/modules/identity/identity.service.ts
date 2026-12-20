import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '../../framework.js';
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import type { DeviceSystem, IpRegion, VerificationMethod } from '@ldpass/contracts';
import { Prisma } from '@ldpass/database';
import type { EventBus } from '@ldpass/event-bus';
import { EVENT_BUS } from '@ldpass/event-bus';
import { BdslmClientService } from '../bdslm/bdslm-client.service.js';
import type { AuthenticatedUser } from '../../shared/auth/session-auth.service.js';
import { PrismaService } from '../../shared/database/prisma.service.js';
import {
  readClientIp,
  readHeader,
  type ApiRequestLike,
} from '../../shared/auth/request-context.js';
import { IpRegionService } from '../../shared/auth/ip-region.service.js';
import {
  readBdslmChatContent,
  readBdslmChatMessageId,
  readBdslmChatSender,
} from '../../shared/bdslm/chat-message.js';
import { SecretHashService } from '../../shared/auth/secret-hash.service.js';
import {
  assertLoginThrottleAllowed,
  assertPinThrottleAllowed,
  createLoginThrottleKeys,
  recordLoginThrottleFailure,
  recordPinThrottleFailure,
  resetLoginThrottle,
  resetPinThrottle,
} from '../../shared/auth/auth-throttle.js';
import { createPasswordlessHash, isPasswordlessHash } from '../../shared/auth/password-state.js';
import { AdminApiTokenService } from '../../shared/auth/admin-api-token.service.js';
import { verifyRemoteAdminToken } from '../../shared/auth/local-admin-token.js';
import {
  anonymizeUserAuditLogs,
  createDeletedUserIdentity,
  releaseExternalIdentities,
} from '../../shared/auth/user-anonymization.js';
import type {
  AccountVerificationContextDto,
  AccountVerificationPinDto,
  AdminLoginDto,
  AdminTokenLoginDto,
  LoginDto,
  RegisterReviewDto,
  RegisterServerStartDto,
  ResubmitReviewDto,
  StartServerAccountRebindDto,
  UpdateAccountAvatarDto,
  UpdateAccountPreferencesDto,
} from './dto.js';

const SERVER_VERIFICATION_TTL_MS = 10 * 60 * 1000;
const DEVICE_LOGIN_APPROVAL_TTL_MS = 10 * 60 * 1000;
const MAX_ACTIVE_DEVICES_PER_SYSTEM = 2;
type ServerVerificationPurpose =
  | 'registration'
  | 'login_device'
  | 'server_account_rebind'
  | 'pass_use'
  | 'pass_top_up';

export interface PublicUser {
  id: string;
  username: string;
  email: string;
  role: string;
  status: string;
  reviewInfo: string | null;
  reviewRejectedReason: string | null;
  serverAccountName: string | null;
  serverAccountVerified: boolean;
  avatarUrl: string | null;
  avatarFallbackUrl: string | null;
  expirationReminderDays: number;
  /** 是否设置过密码；QQ 一键开通的账户为 false。 */
  hasPassword: boolean;
}

interface ServerVerificationStartResult {
  user: PublicUser;
  nextAction?: 'send_code_in_server_chat';
  challenge: {
    id: string;
    serverId: string;
    code: string;
    expiresAt: string;
  };
}

export interface LoginRedirectValidationResult {
  clientApplication: {
    clientId: string;
    name: string;
  };
  redirectUri: string;
  state: string | null;
}

export interface ClientApplicationAccessResult {
  clientApplication: {
    clientId: string;
    name: string;
  };
  allowedOrigin: string | null;
}

export interface ClientSessionValidationResult {
  authenticated: boolean;
  clientApplication: {
    clientId: string;
    name: string;
  };
  user: PublicUser | null;
}

export interface AccountVerificationRedirectResult {
  clientApplication: {
    clientId: string;
    name: string;
  };
  redirectUri: string;
  state: string | null;
}

export interface AccountVerificationSuccessResult {
  verified: true;
  method: VerificationMethod;
  user: PublicUser;
  redirect: AccountVerificationRedirectResult | null;
  callbackUrl: string | null;
}

export interface AccountServerVerificationStartResult {
  user: PublicUser;
  redirect: AccountVerificationRedirectResult | null;
  challenge: {
    id: string;
    serverId: string;
    code: string;
    expiresAt: string;
  };
}

export interface AccountServerVerificationCheckResult {
  status: 'waiting' | 'verified' | 'rotated' | 'expired';
  method: Extract<VerificationMethod, 'server_account'>;
  user: PublicUser;
  redirect: AccountVerificationRedirectResult | null;
  callbackUrl: string | null;
  challenge?: {
    id: string;
    serverId: string;
    code: string;
    expiresAt: string;
  };
}

export interface ServerAccountRebindCheckResult {
  status: 'waiting' | 'verified' | 'rotated' | 'expired';
  user: PublicUser;
  challenge?: {
    id: string;
    code: string;
    expiresAt: string;
    serverId: string;
  };
}

export interface LoginDeviceResult {
  id: string;
  system: DeviceSystem;
  label: string | null;
  trustedUntil: Date | null;
  lastLoginIp: string | null;
  lastLoginIpRegion: IpRegion | null;
  lastLoginAt: Date | null;
  isNew: boolean;
}

interface LoginDeviceState {
  system: DeviceSystem;
  label: string;
  fingerprintHash: string;
  trustedUntil: Date;
  lastLoginIp: string | null;
  lastLoginIpRegion: IpRegion | null;
  lastLoginAt: Date;
  existingDevice: {
    id: string;
    revokedAt: Date | null;
  } | null;
  activeDeviceCount: number;
  activeSessionDeviceCount: number;
}

export interface LoginSuccessResult {
  user: PublicUser;
  loginIdentifierType: 'username' | 'email';
  device: LoginDeviceResult | null;
  nextAction: 'authenticated';
}

export interface LoginRestrictedResult {
  user: PublicUser;
  loginIdentifierType: 'username' | 'email';
  device: LoginDeviceResult | null;
  nextAction: 'account_status';
}

export interface LoginDeviceApprovalResult {
  id: string;
  deviceSystem: DeviceSystem;
  deviceLabel: string | null;
  expiresAt: string;
}

export interface LoginDeviceVerificationRequiredResult {
  user: PublicUser;
  loginIdentifierType: 'username' | 'email';
  device: null;
  nextAction: 'verify_new_device';
  challenge?: {
    id: string;
    serverId: string;
    code: string;
    expiresAt: string;
  };
  approval?: LoginDeviceApprovalResult;
}

export type LoginResult =
  | LoginSuccessResult
  | LoginRestrictedResult
  | LoginDeviceVerificationRequiredResult;

@Injectable()
export class IdentityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secretHash: SecretHashService,
    private readonly bdslmClient: BdslmClientService,
    private readonly ipRegionService: IpRegionService,
    @Inject(EVENT_BUS) private readonly eventBus: EventBus,
    private readonly adminApiTokens: AdminApiTokenService,
  ) {}

  async registerForAdminReview(
    dto: RegisterReviewDto,
    request: ApiRequestLike,
  ): Promise<{ user: PublicUser }> {
    const username = dto.username.trim();
    const email = dto.email.trim().toLowerCase();
    const reviewInfo = dto.reviewInfo.trim();

    await this.ensureUniqueIdentity(username, email);

    const registrationIp = readClientIp(request);
    const registrationIpRegion = await this.ipRegionService.resolve(registrationIp);
    const user = await this.prisma.user.create({
      data: {
        username,
        email,
        passwordHash: await this.secretHash.hashSecret(dto.password, 'password'),
        status: 'PendingReview',
        reviewInfo,
        registrationIp,
        registrationIpRegion: this.toIpRegionJson(registrationIpRegion),
      },
    });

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

    return {
      user: this.toPublicUser(user),
    };
  }

  async startServerRegistration(
    dto: RegisterServerStartDto,
    request: ApiRequestLike,
  ): Promise<ServerVerificationStartResult> {
    const username = dto.username.trim();
    const email = dto.email.trim().toLowerCase();
    const serverId = dto.serverId.trim();

    await this.ensureUniqueIdentity(username, email);
    await this.ensureServerAccountAvailable(serverId);

    const lastCheckedChatId = await this.readLatestChatId();
    const code = this.createReadableCode();
    const expiresAt = new Date(Date.now() + SERVER_VERIFICATION_TTL_MS);
    const registrationIp = readClientIp(request);
    const registrationIpRegion = await this.ipRegionService.resolve(registrationIp);
    const user = await this.prisma.user.create({
      data: {
        username,
        email,
        passwordHash: await this.secretHash.hashSecret(dto.password, 'password'),
        status: 'WaitingServerVerification',
        reviewInfo: `服务器账号验证：${serverId}`,
        registrationIp,
        registrationIpRegion: this.toIpRegionJson(registrationIpRegion),
        serverAccountName: serverId,
        serverChallenges: {
          create: {
            serverId,
            purpose: 'registration',
            codeHash: await this.secretHash.hashSecret(code, 'server-verification-code'),
            lastCheckedChatId,
            expiresAt,
          },
        },
      },
      include: {
        serverChallenges: {
          orderBy: {
            createdAt: 'desc',
          },
          take: 1,
        },
      },
    });

    const challenge = user.serverChallenges[0];
    if (!challenge) {
      throw new Error('Server verification challenge was not created.');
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
        reviewInfo: user.reviewInfo ?? '',
        registrationIp,
        ipRegion: registrationIpRegion,
        reviewMode: 'server_account_verification',
      },
    });

    await this.eventBus.publish({
      type: 'ServerVerificationCodeIssued',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: 'system',
      actorId: 'system',
      payload: {
        userId: user.id,
        serverId,
        verificationId: challenge.id,
        expiresAt: expiresAt.toISOString(),
        purpose: 'registration',
      },
    });

    return {
      user: this.toPublicUser(user),
      nextAction: 'send_code_in_server_chat',
      challenge: {
        id: challenge.id,
        serverId,
        code,
        expiresAt: expiresAt.toISOString(),
      },
    };
  }

  async login(dto: LoginDto, request?: ApiRequestLike): Promise<LoginResult> {
    const identifier = dto.identifier.trim();
    const throttleKeys = createLoginThrottleKeys(identifier, request);
    assertLoginThrottleAllowed(throttleKeys);

    const isEmail = identifier.includes('@');
    const user = await this.prisma.user.findUnique({
      where: isEmail ? { email: identifier.toLowerCase() } : { username: identifier },
    });

    const passwordValid = user
      ? await this.secretHash.verifySecretAndUpgrade(
          dto.password,
          user.passwordHash,
          'password',
          (upgradedHash) =>
            this.prisma.user.update({
              where: { id: user.id },
              data: { passwordHash: upgradedHash },
            }),
        )
      : false;

    if (!user || !passwordValid) {
      recordLoginThrottleFailure(throttleKeys);
      throw new UnauthorizedException('用户名、邮箱或密码不正确。');
    }

    resetLoginThrottle(throttleKeys);

    if (user.status === 'Deleted') {
      throw new UnauthorizedException('账户不存在或已经被删除。');
    }

    if (user.status !== 'Active') {
      const device = await this.recordLoginDevice(user.id, dto, request);

      await this.eventBus.publish({
        type: 'UserLoggedIn',
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        actorType: 'user',
        actorId: user.id,
        payload: {
          userId: user.id,
          ...(device ? { deviceId: device.id } : {}),
          accountStatus: user.status,
          restricted: true,
        },
      });

      return {
        user: this.toPublicUser(user),
        loginIdentifierType: isEmail ? 'email' : 'username',
        device,
        nextAction: 'account_status',
      };
    }

    const deviceState = await this.readLoginDeviceState(user.id, dto, request);
    if (this.requiresNewDeviceVerification(deviceState)) {
      const approval =
        deviceState.activeSessionDeviceCount > 0
          ? await this.createDeviceLoginApproval(user.id, deviceState, request)
          : undefined;
      const challenge =
        user.serverAccountVerified && user.serverAccountName
          ? await this.createServerVerificationChallenge(
              user.id,
              user.serverAccountName,
              'login_device',
            )
          : undefined;

      if (!approval && !challenge) {
        throw new UnauthorizedException(
          '新设备登录需要服务器账号验证或已登录设备确认。当前账户暂无可用验证方式，请联系管理员处理。',
        );
      }

      return {
        user: this.toPublicUser(user),
        loginIdentifierType: isEmail ? 'email' : 'username',
        device: null,
        nextAction: 'verify_new_device',
        ...(challenge ? { challenge } : {}),
        ...(approval ? { approval } : {}),
      };
    }

    const device = await this.recordLoginDevice(user.id, dto, request);

    await this.eventBus.publish({
      type: 'UserLoggedIn',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: 'user',
      actorId: user.id,
      payload: {
        userId: user.id,
        ...(device ? { deviceId: device.id } : {}),
      },
    });

    return {
      user: this.toPublicUser(user),
      loginIdentifierType: isEmail ? 'email' : 'username',
      device,
      nextAction: 'authenticated',
    };
  }

  async validateLoginRedirect(query: {
    client_id?: string;
    redirect_uri?: string;
    state?: string;
  }): Promise<LoginRedirectValidationResult> {
    const clientId = query.client_id?.trim();
    const redirectUri = query.redirect_uri?.trim();

    if (!clientId || !redirectUri) {
      throw new BadRequestException('缺少 client_id 或 redirect_uri。');
    }

    const application = await this.prisma.clientApplication.findUnique({
      where: {
        clientId,
      },
    });

    if (!application || !application.enabled) {
      throw new BadRequestException('客户端应用不存在或已停用。');
    }

    const normalizedRedirectUri = this.normalizeRedirectUri(redirectUri);
    const allowedRedirects = this.readStringArray(application.allowedRedirects);

    if (!allowedRedirects.includes(normalizedRedirectUri)) {
      throw new BadRequestException('redirect_uri 不在客户端应用允许列表中。');
    }

    return {
      clientApplication: {
        clientId: application.clientId,
        name: application.name,
      },
      redirectUri: normalizedRedirectUri,
      state: query.state ?? null,
    };
  }

  async validateClientApplicationAccess(
    query: {
      client_id?: string;
    },
    request: ApiRequestLike,
  ): Promise<ClientApplicationAccessResult> {
    const clientId = query.client_id?.trim();
    if (!clientId) {
      throw new BadRequestException('缺少 client_id。');
    }

    const application = await this.prisma.clientApplication.findUnique({
      where: {
        clientId,
      },
    });

    if (!application || !application.enabled) {
      throw new BadRequestException('客户端应用不存在或已停用。');
    }

    const origin = this.readRequestOrigin(request);
    if (origin) {
      const allowedOrigins = this.readStringArray(application.allowedOrigins);
      if (!allowedOrigins.includes(origin)) {
        throw new BadRequestException('请求来源不在客户端应用允许列表中。');
      }
    }

    return {
      clientApplication: {
        clientId: application.clientId,
        name: application.name,
      },
      allowedOrigin: origin,
    };
  }

  createClientSessionValidationResult(
    access: ClientApplicationAccessResult,
    user: AuthenticatedUser | null,
  ): ClientSessionValidationResult {
    const activeUser = user?.status === 'Active' ? user : null;

    return {
      authenticated: Boolean(activeUser),
      clientApplication: access.clientApplication,
      user: activeUser
        ? {
            id: activeUser.id,
            username: activeUser.username,
            email: activeUser.email,
            role: activeUser.role,
            status: activeUser.status,
            reviewInfo: activeUser.reviewInfo,
            reviewRejectedReason: activeUser.reviewRejectedReason,
            serverAccountName: activeUser.serverAccountName,
            serverAccountVerified: activeUser.serverAccountVerified,
            avatarUrl: activeUser.avatarUrl,
            avatarFallbackUrl: activeUser.avatarFallbackUrl,
            expirationReminderDays: activeUser.expirationReminderDays,
            hasPassword: activeUser.hasPassword,
          }
        : null,
    };
  }

  async resubmitReviewInfo(
    user: AuthenticatedUser,
    dto: ResubmitReviewDto,
    request: ApiRequestLike,
  ): Promise<{ user: PublicUser }> {
    const existingUser = await this.prisma.user.findUnique({
      where: {
        id: user.id,
      },
    });

    if (!existingUser) {
      throw new UnauthorizedException('账户不存在或已经被删除。');
    }

    if (existingUser.role !== 'user') {
      throw new BadRequestException('管理员账户不能提交普通用户注册审核信息。');
    }

    if (existingUser.status !== 'Rejected' && existingUser.status !== 'PendingReview') {
      throw new BadRequestException('当前账户状态不能重新提交审核信息。');
    }

    const reviewInfo = dto.reviewInfo.trim();
    const registrationIp = readClientIp(request);
    const registrationIpRegion = await this.ipRegionService.resolve(registrationIp);
    const updatedUser = await this.prisma.user.update({
      where: {
        id: existingUser.id,
      },
      data: {
        status: 'PendingReview',
        reviewInfo,
        reviewRejectedReason: null,
        registrationIp,
        registrationIpRegion: this.toIpRegionJson(registrationIpRegion),
      },
    });

    await this.eventBus.publish({
      type: 'UserRegistrationSubmitted',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: 'user',
      actorId: updatedUser.id,
      payload: {
        userId: updatedUser.id,
        username: updatedUser.username,
        email: updatedUser.email,
        reviewInfo,
        registrationIp,
        ipRegion: registrationIpRegion,
        reviewMode: 'admin_review',
        resubmitted: true,
        previousStatus: existingUser.status,
      },
    });

    return {
      user: this.toPublicUser(updatedUser),
    };
  }

  async adminLogin(
    dto: AdminLoginDto,
    request?: ApiRequestLike,
  ): Promise<{ user: PublicUser; device: LoginDeviceResult | null }> {
    const identifier = dto.identifier.trim();
    const throttleKeys = createLoginThrottleKeys(identifier, request);
    assertLoginThrottleAllowed(throttleKeys);

    const isEmail = identifier.includes('@');
    const user = await this.prisma.user.findUnique({
      where: isEmail ? { email: identifier.toLowerCase() } : { username: identifier },
    });

    const passwordValid = user
      ? await this.secretHash.verifySecretAndUpgrade(
          dto.password,
          user.passwordHash,
          'password',
          (upgradedHash) =>
            this.prisma.user.update({
              where: { id: user.id },
              data: { passwordHash: upgradedHash },
            }),
        )
      : false;

    if (!user || !passwordValid) {
      recordLoginThrottleFailure(throttleKeys);
      throw new UnauthorizedException('用户名、邮箱或密码不正确。');
    }

    if (user.status !== 'Active') {
      throw new UnauthorizedException('账户尚未激活，请等待审核或完成服务器验证。');
    }

    if (user.role !== 'admin' && user.role !== 'super_admin') {
      throw new UnauthorizedException('该账户没有管理员权限。');
    }

    if (!user.pinHash) {
      throw new UnauthorizedException(
        '管理员账号尚未设置 PIN，请先通过 seed:super-admin 配置 SEED_ADMIN_PIN。',
      );
    }

    assertPinThrottleAllowed(user.id);

    const pinVerificationId = randomUUID();
    const pinValid = await this.secretHash.verifySecretAndUpgrade(
      dto.secondFactor,
      user.pinHash,
      'pin',
      (upgradedHash) =>
        this.prisma.user.update({
          where: { id: user.id },
          data: { pinHash: upgradedHash },
        }),
    );

    if (!pinValid) {
      recordPinThrottleFailure(user.id);
      throw new UnauthorizedException('管理员 PIN 不正确。');
    }

    resetPinThrottle(user.id);
    resetLoginThrottle(throttleKeys);

    const device = await this.recordLoginDevice(user.id, dto, request);

    await this.eventBus.publish({
      type: 'PinVerificationSucceeded',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: 'admin',
      actorId: user.id,
      payload: {
        userId: user.id,
        challengeId: pinVerificationId,
        purpose: 'login',
      },
    });

    await this.eventBus.publish({
      type: 'UserLoggedIn',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: 'admin',
      actorId: user.id,
      payload: {
        userId: user.id,
        ...(device ? { deviceId: device.id } : {}),
      },
    });

    return {
      user: this.toPublicUser(user),
      device,
    };
  }

  /**
   * 本地开发免密登录：直接取一个可用的管理员账号。
   *
   * 优先使用 LDPASS_LOCAL_DEV_ADMIN_USERNAME（默认 admin），
   * 该账号不可用时退回到最早创建的 Active 超级管理员/管理员。
   */
  async resolveLocalDevAdmin(): Promise<PublicUser> {
    const preferredUsername = process.env.LDPASS_LOCAL_DEV_ADMIN_USERNAME?.trim() || 'admin';
    const preferredUser = await this.prisma.user.findUnique({
      where: {
        username: preferredUsername,
      },
    });

    const adminUser =
      preferredUser && this.isActiveAdminUser(preferredUser)
        ? preferredUser
        : ((await this.prisma.user.findFirst({
            where: {
              status: 'Active',
              role: 'super_admin',
            },
            orderBy: {
              createdAt: 'asc',
            },
          })) ??
          (await this.prisma.user.findFirst({
            where: {
              status: 'Active',
              role: 'admin',
            },
            orderBy: {
              createdAt: 'asc',
            },
          })));

    if (!adminUser) {
      throw new NotFoundException(
        '本地开发环境没有可用的管理员账号，请先运行 pnpm seed:super-admin 创建初始管理员。',
      );
    }

    await this.eventBus.publish({
      type: 'UserLoggedIn',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: 'admin',
      actorId: adminUser.id,
      payload: {
        userId: adminUser.id,
      },
    });

    return this.toPublicUser(adminUser);
  }

  /**
   * 本机开发「管理员 Token 登录」。
   *
   * 先查本地 Token 仓储；未命中时调用生产端 `GET /api/admin/api-tokens`
   * 做只读校验并读取 Token Owner 身份。生产端管理员在本地没有账号时，
   * 会创建一个无密码的本机联调镜像账号（优先沿用同 ID / 同用户名的本地账号）。
   * 仅在 development + 本机管理员登录开关下由控制器放行。
   */
  async loginWithLocalAdminToken(
    dto: AdminTokenLoginDto,
    request: ApiRequestLike,
  ): Promise<{ user: PublicUser }> {
    const token = dto.token.trim();
    if (!token) {
      throw new BadRequestException('请输入管理员 Token。');
    }

    const localRecord = await this.adminApiTokens.findTokenRecord(token);

    if (localRecord) {
      if (localRecord.revokedAt) {
        throw new UnauthorizedException('管理员 Token 无效、已过期或已撤销。');
      }
      if (localRecord.expiresAt && localRecord.expiresAt.getTime() <= Date.now()) {
        throw new UnauthorizedException('管理员 Token 无效、已过期或已撤销。');
      }

      const localUser = await this.prisma.user.findUnique({
        where: {
          id: localRecord.ownerUserId,
        },
      });
      if (!localUser || !this.isActiveAdminUser(localUser)) {
        throw new ForbiddenException('该 Token 的所有者当前不是有效管理员。');
      }

      await this.adminApiTokens.touchToken(localRecord);
      return this.completeLocalAdminTokenLogin(localUser);
    }

    const baseUrl =
      process.env.LDPASS_LOCAL_ADMIN_TOKEN_VERIFY_BASE_URL?.trim() ||
      'https://ldpass.shangxiaoguan.top';
    const configuredTimeout = Number.parseInt(
      process.env.LDPASS_LOCAL_ADMIN_TOKEN_VERIFY_TIMEOUT_MS ?? '',
      10,
    );
    const timeoutMs =
      Number.isFinite(configuredTimeout) && configuredTimeout > 0 ? configuredTimeout : 8000;
    const verified = await verifyRemoteAdminToken({ token, baseUrl, timeoutMs });

    if (!verified.ok) {
      if (verified.reason === 'invalid') {
        throw new UnauthorizedException('管理员 Token 无效、已过期或已撤销。');
      }
      if (verified.reason === 'forbidden') {
        throw new ForbiddenException('该 Token 的所有者当前不是有效管理员。');
      }
      if (verified.reason === 'not_personal') {
        throw new BadRequestException('全局引导 Token 没有创建者账号，请使用个人管理员 Token。');
      }
      throw new ServiceUnavailableException(
        '无法连接生产环境验证管理员 Token，请检查网络或验证地址配置。',
      );
    }

    const remoteUser = await this.resolveLocalUserForRemoteAdminToken(verified.viewer);
    return this.completeLocalAdminTokenLogin(remoteUser);
  }

  private async completeLocalAdminTokenLogin(user: {
    id: string;
    username: string;
    email: string;
    role: string;
    status: string;
    reviewInfo: string | null;
    reviewRejectedReason: string | null;
    serverAccountName: string | null;
    serverAccountVerified: boolean;
    avatarUrl: string | null;
    expirationReminderDays: number;
    passwordHash: string;
  }): Promise<{ user: PublicUser }> {
    await this.eventBus.publish({
      type: 'UserLoggedIn',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: 'admin',
      actorId: user.id,
      payload: {
        userId: user.id,
      },
    });

    return {
      user: this.toPublicUser(user),
    };
  }

  private async resolveLocalUserForRemoteAdminToken(viewer: {
    userId: string;
    username: string;
    email?: string;
    role: 'admin' | 'super_admin';
    serverAccountName?: string;
    serverAccountVerified?: boolean;
  }) {
    const userById = await this.prisma.user.findUnique({
      where: {
        id: viewer.userId,
      },
    });
    if (userById) {
      if (!this.isActiveAdminUser(userById)) {
        throw new ForbiddenException('生产端管理员 Token 对应的本地账号当前不是有效管理员。');
      }
      return userById;
    }

    const username = viewer.username.trim();
    if (!username) {
      throw new UnauthorizedException('管理员 Token 没有可用的创建者用户名。');
    }

    const userByName = await this.prisma.user.findUnique({
      where: {
        username,
      },
    });
    if (userByName) {
      if (!this.isActiveAdminUser(userByName)) {
        throw new ForbiddenException('生产端管理员 Token 对应的本地同名账号当前不是有效管理员。');
      }
      return userByName;
    }

    const email = viewer.email?.trim().toLowerCase() || `${viewer.userId}@local.invalid`;
    const emailConflict = await this.prisma.user.findUnique({
      where: {
        email,
      },
      select: {
        id: true,
      },
    });
    if (emailConflict) {
      throw new ConflictException('生产端管理员身份与本地已有账号冲突，无法自动建立本机联调账号。');
    }

    return this.prisma.user.create({
      data: {
        id: viewer.userId,
        username,
        email,
        passwordHash: createPasswordlessHash(),
        role: viewer.role,
        status: 'Active',
        reviewInfo: '本机开发：通过生产端管理员 Token 登录自动建立',
        serverAccountName: viewer.serverAccountName ?? null,
        serverAccountVerified: viewer.serverAccountVerified === true,
      },
    });
  }

  private isActiveAdminUser(user: { role: string; status: string }): boolean {
    return user.status === 'Active' && (user.role === 'admin' || user.role === 'super_admin');
  }

  async deleteOwnAccount(
    user: AuthenticatedUser,
    password: string,
    confirmUsername: string,
  ): Promise<{ ok: true }> {
    const existingUser = await this.prisma.user.findUnique({
      where: {
        id: user.id,
      },
    });

    if (!existingUser) {
      throw new UnauthorizedException('账户不存在或已经被删除。');
    }

    if (existingUser.role !== 'user') {
      throw new BadRequestException('管理员账户不能通过普通账户注销入口删除。');
    }

    if (existingUser.status === 'Deleted') {
      throw new BadRequestException('账户已经处于删除状态。');
    }

    // 无密码账户改为「输入当前用户名」确认，否则这类用户永远无法注销。
    if (isPasswordlessHash(existingUser.passwordHash)) {
      if (existingUser.username !== confirmUsername.trim()) {
        throw new BadRequestException('请输入当前用户名以确认注销。');
      }
    } else if (
      !(await this.secretHash.verifySecret(password, existingUser.passwordHash, 'password'))
    ) {
      throw new UnauthorizedException('密码不正确，无法注销账户。');
    }

    const now = new Date();

    const deletedIdentity = createDeletedUserIdentity(user.id);

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: {
          id: user.id,
        },
        data: {
          username: deletedIdentity.username,
          email: deletedIdentity.email,
          passwordHash: deletedIdentity.passwordHash,
          pinHash: null,
          status: 'Deleted',
          reviewInfo: null,
          reviewRejectedReason: 'self_requested',
          registrationIp: null,
          registrationIpRegion: Prisma.JsonNull,
          serverAccountName: null,
          serverAccountVerified: false,
          avatarUrl: null,
        },
      });

      await tx.serverVerificationChallenge.updateMany({
        where: {
          userId: user.id,
          status: 'active',
        },
        data: {
          status: 'cancelled',
        },
      });

      await tx.authSession.updateMany({
        where: {
          userId: user.id,
          revokedAt: null,
        },
        data: {
          revokedAt: now,
        },
      });

      await tx.device.updateMany({
        where: {
          userId: user.id,
          revokedAt: null,
        },
        data: {
          revokedAt: now,
        },
      });

      await tx.accessKey.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: now } });
      await releaseExternalIdentities(tx, user.id);

      await anonymizeUserAuditLogs(tx, existingUser, deletedIdentity);
    });

    await this.eventBus.publish({
      type: 'UserAccountDeleted',
      eventId: randomUUID(),
      occurredAt: now.toISOString(),
      actorType: 'user',
      actorId: user.id,
      payload: {
        userId: user.id,
        reason: 'self_requested',
      },
    });

    await anonymizeUserAuditLogs(this.prisma, existingUser, deletedIdentity);

    return {
      ok: true,
    };
  }

  async setPin(user: AuthenticatedUser, password: string, pin: string): Promise<{ ok: true }> {
    const existingUser = await this.prisma.user.findUnique({
      where: {
        id: user.id,
      },
    });

    if (!existingUser) {
      throw new UnauthorizedException('账户不存在或已经被删除。');
    }

    if (!(await this.secretHash.verifySecret(password, existingUser.passwordHash, 'password'))) {
      throw new UnauthorizedException('当前密码不正确，无法设置 PIN。');
    }

    await this.prisma.user.update({
      where: {
        id: user.id,
      },
      data: {
        pinHash: await this.secretHash.hashSecret(pin, 'pin'),
      },
    });

    await this.eventBus.publish({
      type: 'CredentialChanged',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: 'user',
      actorId: user.id,
      payload: {
        userId: user.id,
        credentialType: 'pin',
        changedBy: 'self',
      },
    });

    return {
      ok: true,
    };
  }

  async verifyAccountWithPin(
    user: AuthenticatedUser,
    dto: AccountVerificationPinDto,
  ): Promise<AccountVerificationSuccessResult> {
    const redirect = await this.validateOptionalAccountVerificationRedirect(dto);
    const existingUser = await this.prisma.user.findUnique({
      where: {
        id: user.id,
      },
    });

    if (!existingUser) {
      throw new UnauthorizedException('账户不存在或已经被删除。');
    }

    if (existingUser.status !== 'Active') {
      throw new BadRequestException('只有已激活账户可以完成账号验证。');
    }

    if (!existingUser.pinHash) {
      throw new BadRequestException('当前账户尚未设置 PIN，请先到账户页设置。');
    }

    assertPinThrottleAllowed(user.id);

    const pinValid = await this.secretHash.verifySecretAndUpgrade(
      dto.pin,
      existingUser.pinHash,
      'pin',
      (upgradedHash) =>
        this.prisma.user.update({
          where: { id: user.id },
          data: { pinHash: upgradedHash },
        }),
    );

    if (!pinValid) {
      recordPinThrottleFailure(user.id);
      throw new UnauthorizedException('PIN 不正确。');
    }

    resetPinThrottle(user.id);

    const verificationId = randomUUID();
    const purpose = this.normalizeAccountVerificationPurpose(dto.purpose);

    await this.eventBus.publish({
      type: 'PinVerificationSucceeded',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: 'user',
      actorId: user.id,
      payload: {
        userId: user.id,
        challengeId: verificationId,
        purpose: 'sensitive_action',
      },
    });

    await this.publishExternalAccountVerificationSucceeded({
      userId: user.id,
      method: 'pin',
      verificationId,
      redirect,
      purpose,
    });

    return {
      verified: true,
      method: 'pin',
      user: this.toPublicUser(existingUser),
      redirect,
      callbackUrl: this.createAccountVerificationCallbackUrl(redirect, 'pin', purpose),
    };
  }

  async startAccountServerVerification(
    user: AuthenticatedUser,
    dto: AccountVerificationContextDto,
  ): Promise<AccountServerVerificationStartResult> {
    const redirect = await this.validateOptionalAccountVerificationRedirect(dto);
    const existingUser = await this.prisma.user.findUnique({
      where: {
        id: user.id,
      },
    });

    if (!existingUser) {
      throw new UnauthorizedException('账户不存在或已经被删除。');
    }

    if (existingUser.status !== 'Active') {
      throw new BadRequestException('只有已激活账户可以完成账号验证。');
    }

    if (!existingUser.serverAccountVerified || !existingUser.serverAccountName) {
      throw new BadRequestException('当前账户尚未绑定已验证的服务器账号。');
    }

    const purpose = this.normalizeAccountVerificationPurpose(dto.purpose);
    const challenge = await this.createServerVerificationChallenge(
      user.id,
      existingUser.serverAccountName,
      'pass_use',
      {
        referenceType: 'external_account_verification',
        referenceId: redirect?.clientApplication.clientId ?? purpose ?? null,
      },
    );

    await this.eventBus.publish({
      type: 'ExternalAccountVerificationRequested',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: 'user',
      actorId: user.id,
      payload: {
        userId: user.id,
        method: 'server_account',
        ...(redirect ? { clientId: redirect.clientApplication.clientId } : {}),
        ...(purpose ? { purpose } : {}),
        verificationId: challenge.id,
        expiresAt: challenge.expiresAt,
      },
    });

    return {
      user: this.toPublicUser(existingUser),
      redirect,
      challenge,
    };
  }

  async checkAccountServerVerification(
    user: AuthenticatedUser,
    challengeId: string,
    dto: AccountVerificationContextDto,
  ): Promise<AccountServerVerificationCheckResult> {
    const redirect = await this.validateOptionalAccountVerificationRedirect(dto);
    const purpose = this.normalizeAccountVerificationPurpose(dto.purpose);
    const challenge = await this.prisma.serverVerificationChallenge.findUnique({
      where: {
        id: challengeId,
      },
      include: {
        user: true,
      },
    });

    if (!challenge) {
      throw new BadRequestException('账号验证请求不存在。');
    }

    if (challenge.userId !== user.id) {
      throw new UnauthorizedException('账号验证请求不属于当前账户。');
    }

    if (
      challenge.purpose !== 'pass_use' ||
      challenge.referenceType !== 'external_account_verification'
    ) {
      throw new BadRequestException('服务器验证请求类型不匹配。');
    }

    if (challenge.status === 'verified') {
      return {
        status: 'verified',
        method: 'server_account',
        user: this.toPublicUser(challenge.user),
        redirect,
        callbackUrl: this.createAccountVerificationCallbackUrl(redirect, 'server_account', purpose),
      };
    }

    if (challenge.status !== 'active') {
      return {
        status: challenge.status === 'expired' ? 'expired' : 'waiting',
        method: 'server_account',
        user: this.toPublicUser(challenge.user),
        redirect,
        callbackUrl: null,
      };
    }

    if (challenge.expiresAt <= new Date()) {
      await this.prisma.serverVerificationChallenge.update({
        where: {
          id: challenge.id,
        },
        data: {
          status: 'expired',
        },
      });

      return {
        status: 'expired',
        method: 'server_account',
        user: this.toPublicUser(challenge.user),
        redirect,
        callbackUrl: null,
      };
    }

    const messages = await this.fetchChatMessagesOrThrow(challenge.lastCheckedChatId + 1);
    const nextLastCheckedChatId = messages.reduce(
      (latest, message) => Math.max(latest, readBdslmChatMessageId(message)),
      challenge.lastCheckedChatId,
    );
    const matchingMessages = messages.filter(
      (message) => readBdslmChatSender(message) === challenge.serverId,
    );

    for (const message of matchingMessages) {
      if (
        await this.secretHash.verifySecret(
          readBdslmChatContent(message),
          challenge.codeHash,
          'server-verification-code',
        )
      ) {
        await this.prisma.serverVerificationChallenge.update({
          where: {
            id: challenge.id,
          },
          data: {
            status: 'verified',
            lastCheckedChatId: nextLastCheckedChatId,
          },
        });

        await this.publishExternalAccountVerificationSucceeded({
          userId: user.id,
          method: 'server_account',
          verificationId: challenge.id,
          redirect,
          purpose,
        });

        return {
          status: 'verified',
          method: 'server_account',
          user: this.toPublicUser(challenge.user),
          redirect,
          callbackUrl: this.createAccountVerificationCallbackUrl(
            redirect,
            'server_account',
            purpose,
          ),
        };
      }
    }

    if (matchingMessages.length > 0) {
      const rotated = await this.rotateServerVerificationCode(
        challenge,
        nextLastCheckedChatId,
        'chat_mismatch',
      );

      return {
        status: 'rotated',
        method: 'server_account',
        user: this.toPublicUser(challenge.user),
        redirect,
        callbackUrl: null,
        challenge: rotated,
      };
    }

    await this.prisma.serverVerificationChallenge.update({
      where: {
        id: challenge.id,
      },
      data: {
        lastCheckedChatId: nextLastCheckedChatId,
      },
    });

    return {
      status: 'waiting',
      method: 'server_account',
      user: this.toPublicUser(challenge.user),
      redirect,
      callbackUrl: null,
    };
  }

  /**
   * 导出当前账户可见的个人数据，对应隐私政策里的「查阅、复制个人信息」。
   *
   * 不导出会话令牌、密码/PIN 哈希、设备指纹哈希、API 密钥等凭据类数据。
   */
  async exportAccountData(user: AuthenticatedUser): Promise<Record<string, unknown>> {
    const [
      profile,
      devices,
      qqConnectBindings,
      qqBotLinks,
      passes,
      ledgerEntries,
      redemptionRequests,
      disputes,
      notifications,
    ] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: user.id } }),
      this.prisma.device.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'asc' } }),
      this.prisma.qqConnectBinding.findMany({ where: { userId: user.id } }),
      this.prisma.yctQqLink.findMany({ where: { ldpassUserId: user.id } }),
      this.prisma.pass.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'asc' } }),
      this.prisma.ledgerEntry.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.redemptionRequest.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.dispute.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'asc' } }),
      this.prisma.userNotification.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    if (!profile) {
      throw new UnauthorizedException('账户不存在或已经被删除。');
    }

    return {
      exportedAt: new Date().toISOString(),
      account: {
        id: profile.id,
        username: profile.username,
        email: profile.email,
        role: profile.role,
        status: profile.status,
        reviewInfo: profile.reviewInfo,
        reviewRejectedReason: profile.reviewRejectedReason,
        serverAccountName: profile.serverAccountName,
        serverAccountVerified: profile.serverAccountVerified,
        avatarUrl: profile.avatarUrl,
        hasPassword: !isPasswordlessHash(profile.passwordHash),
        createdAt: profile.createdAt,
        updatedAt: profile.updatedAt,
      },
      devices: devices.map((device) => ({
        id: device.id,
        system: device.system,
        label: device.label,
        trustedUntil: device.trustedUntil,
        lastLoginAt: device.lastLoginAt,
        lastLoginIp: device.lastLoginIp,
        revokedAt: device.revokedAt,
        createdAt: device.createdAt,
      })),
      qqLogins: qqConnectBindings.map((binding) => ({
        openId: binding.openId,
        unionId: binding.unionId,
        nickname: binding.nickname,
        avatarUrl: binding.avatarUrl,
        lastLoginAt: binding.lastLoginAt,
        createdAt: binding.createdAt,
      })),
      qqBotLinks: qqBotLinks.map((link) => ({
        scope: link.qqScope,
        status: link.status,
        groupOpenId: link.groupOpenId,
        lastSeenAt: link.lastSeenAt,
        createdAt: link.createdAt,
      })),
      passes: passes.map((pass) => ({
        id: pass.id,
        providerId: pass.providerId,
        templateId: pass.templateId,
        status: pass.status,
        publicNumber: pass.publicNumber,
        maskedNumber: pass.maskedNumber,
        balanceValue: pass.balanceValue.toString(),
        frozenValue: pass.frozenValue.toString(),
        expiresAt: pass.expiresAt,
        addedAt: pass.addedAt,
        archivedAt: pass.archivedAt,
        createdAt: pass.createdAt,
        updatedAt: pass.updatedAt,
      })),
      ledgerEntries: ledgerEntries.map((entry) => ({
        id: entry.id,
        passId: entry.passId,
        benefitType: entry.benefitType,
        reason: entry.reason,
        beforeValue: entry.beforeValue.toString(),
        changeValue: entry.changeValue.toString(),
        afterValue: entry.afterValue.toString(),
        note: entry.note,
        createdAt: entry.createdAt,
      })),
      redemptionRequests: redemptionRequests.map((request) => ({
        id: request.id,
        passId: request.passId,
        status: request.status,
        verificationMethod: request.verificationMethod,
        requestedValue: request.requestedValue?.toString() ?? null,
        createdAt: request.createdAt,
        updatedAt: request.updatedAt,
      })),
      disputes: disputes.map((dispute) => ({
        id: dispute.id,
        passId: dispute.passId,
        status: dispute.status,
        subjectType: dispute.subjectType,
        subjectId: dispute.subjectId,
        reason: dispute.reason,
        resolutionNote: dispute.resolutionNote,
        createdAt: dispute.createdAt,
        updatedAt: dispute.updatedAt,
      })),
      notifications: notifications.map((notification) => ({
        id: notification.id,
        kind: notification.kind,
        title: notification.title,
        body: notification.body,
        readAt: notification.readAt,
        createdAt: notification.createdAt,
      })),
    };
  }

  async changePassword(
    user: AuthenticatedUser,
    currentPassword: string,
    nextPassword: string,
  ): Promise<{ ok: true }> {
    const existingUser = await this.prisma.user.findUnique({
      where: {
        id: user.id,
      },
    });

    if (!existingUser) {
      throw new UnauthorizedException('账户不存在或已经被删除。');
    }

    // 通过 QQ 一键开通的账户从未设置过密码，允许直接设置，不校验「当前密码」。
    if (!isPasswordlessHash(existingUser.passwordHash)) {
      if (!currentPassword) {
        throw new BadRequestException('请输入当前密码。');
      }

      if (
        !(await this.secretHash.verifySecret(
          currentPassword,
          existingUser.passwordHash,
          'password',
        ))
      ) {
        throw new UnauthorizedException('当前密码不正确，无法修改密码。');
      }
    }

    await this.prisma.user.update({
      where: {
        id: user.id,
      },
      data: {
        passwordHash: await this.secretHash.hashSecret(nextPassword, 'password'),
      },
    });

    await this.eventBus.publish({
      type: 'CredentialChanged',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: 'user',
      actorId: user.id,
      payload: {
        userId: user.id,
        credentialType: 'password',
        changedBy: 'self',
      },
    });

    return {
      ok: true,
    };
  }

  async startServerAccountRebind(
    user: AuthenticatedUser,
    dto: StartServerAccountRebindDto,
  ): Promise<ServerVerificationStartResult> {
    const serverId = dto.serverId.trim();

    if (user.serverAccountName === serverId && user.serverAccountVerified) {
      throw new BadRequestException('这个服务器账号已经绑定到当前账户。');
    }

    await this.ensureServerAccountAvailable(serverId, user.id);

    const challenge = await this.createServerVerificationChallenge(
      user.id,
      serverId,
      'server_account_rebind',
    );
    const latestUser = await this.prisma.user.findUnique({
      where: {
        id: user.id,
      },
    });

    if (!latestUser) {
      throw new UnauthorizedException('账户不存在或已经被删除。');
    }

    return {
      user: this.toPublicUser(latestUser),
      nextAction: 'send_code_in_server_chat',
      challenge,
    };
  }

  async checkServerAccountRebind(
    user: AuthenticatedUser,
    challengeId: string,
    currentSessionId: string,
    currentDeviceId: string | null,
  ): Promise<ServerAccountRebindCheckResult> {
    const challenge = await this.prisma.serverVerificationChallenge.findUnique({
      where: {
        id: challengeId,
      },
      include: {
        user: true,
      },
    });

    if (!challenge) {
      throw new BadRequestException('服务器账号换绑请求不存在。');
    }

    if (challenge.userId !== user.id) {
      throw new UnauthorizedException('服务器账号换绑请求不属于当前账户。');
    }

    if (challenge.purpose !== 'server_account_rebind') {
      throw new BadRequestException('服务器验证请求类型不匹配。');
    }

    if (challenge.status !== 'active') {
      return {
        status: challenge.status === 'verified' ? 'verified' : 'waiting',
        user: this.toPublicUser(challenge.user),
      };
    }

    if (challenge.expiresAt <= new Date()) {
      await this.prisma.serverVerificationChallenge.update({
        where: {
          id: challenge.id,
        },
        data: {
          status: 'expired',
        },
      });

      return {
        status: 'expired',
        user: this.toPublicUser(challenge.user),
      };
    }

    const messages = await this.fetchChatMessagesOrThrow(challenge.lastCheckedChatId + 1);
    const nextLastCheckedChatId = messages.reduce(
      (latest, message) => Math.max(latest, readBdslmChatMessageId(message)),
      challenge.lastCheckedChatId,
    );
    const matchingMessages = messages.filter(
      (message) => readBdslmChatSender(message) === challenge.serverId,
    );

    for (const message of matchingMessages) {
      if (
        await this.secretHash.verifySecret(
          readBdslmChatContent(message),
          challenge.codeHash,
          'server-verification-code',
        )
      ) {
        await this.ensureServerAccountAvailable(challenge.serverId, user.id);

        const now = new Date();
        const previousServerId = challenge.user.serverAccountName ?? '';
        const devicesToRevoke = await this.prisma.device.findMany({
          where: {
            userId: user.id,
            revokedAt: null,
            ...(currentDeviceId ? { id: { not: currentDeviceId } } : {}),
          },
          select: {
            id: true,
          },
        });
        const revokedDeviceIds = devicesToRevoke.map((device) => device.id);

        const updatedUser = await this.prisma.$transaction(async (tx) => {
          await tx.serverVerificationChallenge.update({
            where: {
              id: challenge.id,
            },
            data: {
              status: 'verified',
              lastCheckedChatId: nextLastCheckedChatId,
            },
          });

          if (revokedDeviceIds.length > 0) {
            await tx.device.updateMany({
              where: {
                id: {
                  in: revokedDeviceIds,
                },
              },
              data: {
                revokedAt: now,
              },
            });
          }

          await tx.authSession.updateMany({
            where: {
              userId: user.id,
              id: {
                not: currentSessionId,
              },
              revokedAt: null,
            },
            data: {
              revokedAt: now,
            },
          });

          return tx.user.update({
            where: {
              id: user.id,
            },
            data: {
              serverAccountName: challenge.serverId,
              serverAccountVerified: true,
            },
          });
        });

        await this.eventBus.publish({
          type: 'ServerAccountVerified',
          eventId: randomUUID(),
          occurredAt: now.toISOString(),
          actorType: 'user',
          actorId: user.id,
          payload: {
            userId: user.id,
            serverId: challenge.serverId,
            verificationId: challenge.id,
          },
        });

        await this.eventBus.publish({
          type: 'ServerAccountRebound',
          eventId: randomUUID(),
          occurredAt: now.toISOString(),
          actorType: 'user',
          actorId: user.id,
          payload: {
            userId: user.id,
            previousServerId,
            nextServerId: challenge.serverId,
            revokedDeviceIds,
          },
        });

        return {
          status: 'verified',
          user: this.toPublicUser(updatedUser),
        };
      }
    }

    if (matchingMessages.length > 0) {
      const rotated = await this.rotateServerVerificationCode(
        challenge,
        nextLastCheckedChatId,
        'chat_mismatch',
      );
      return {
        status: 'rotated',
        user: this.toPublicUser(challenge.user),
        challenge: rotated,
      };
    }

    await this.prisma.serverVerificationChallenge.update({
      where: {
        id: challenge.id,
      },
      data: {
        lastCheckedChatId: nextLastCheckedChatId,
      },
    });

    return {
      status: 'waiting',
      user: this.toPublicUser(challenge.user),
    };
  }

  async updateAccountPreferences(
    user: AuthenticatedUser,
    dto: UpdateAccountPreferencesDto,
  ): Promise<{ user: PublicUser }> {
    const existingUser = await this.prisma.user.findUnique({
      where: {
        id: user.id,
      },
    });

    if (!existingUser) {
      throw new UnauthorizedException('账户不存在或已经被删除。');
    }

    const updatedUser = await this.prisma.user.update({
      where: {
        id: user.id,
      },
      data: {
        expirationReminderDays: dto.expirationReminderDays,
      },
    });

    await this.eventBus.publish({
      type: 'UserPreferencesUpdated',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: 'user',
      actorId: user.id,
      payload: {
        userId: user.id,
        expirationReminderDays: updatedUser.expirationReminderDays,
        previousExpirationReminderDays: existingUser.expirationReminderDays,
      },
    });

    return {
      user: this.toPublicUser(updatedUser),
    };
  }

  async updateAccountAvatar(
    user: AuthenticatedUser,
    dto: UpdateAccountAvatarDto,
  ): Promise<{
    user: PublicUser;
    nextAction: 'pending_review' | 'updated';
    request?: {
      id: string;
      status: string;
      currentAvatarUrl: string | null;
      proposedAvatarUrl: string | null;
      reason: string | null;
      createdAt: string;
    };
  }> {
    const existingUser = await this.prisma.user.findUnique({
      where: {
        id: user.id,
      },
    });

    if (!existingUser) {
      throw new UnauthorizedException('账户不存在或已经被删除。');
    }

    if (existingUser.status !== 'Active') {
      throw new BadRequestException('只有已激活账户可以修改头像。');
    }

    const proposedAvatarUrl = this.normalizeUserAvatarUrl(dto.avatarUrl);
    const reason = dto.reason?.trim() || null;

    if (!proposedAvatarUrl) {
      if (!existingUser.avatarUrl) {
        throw new BadRequestException('当前已经使用默认头像。');
      }

      const pendingRequest = await this.prisma.userAvatarChangeRequest.findFirst({
        where: {
          userId: user.id,
          status: 'PendingReview',
        },
        select: {
          id: true,
        },
      });

      if (pendingRequest) {
        throw new ConflictException('已有待审核的头像变更，请等待管理员处理后再恢复默认头像。');
      }

      const updatedUser = await this.prisma.user.update({
        where: {
          id: user.id,
        },
        data: {
          avatarUrl: null,
        },
      });

      await this.eventBus.publish({
        type: 'UserAvatarReverted',
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        actorType: 'user',
        actorId: user.id,
        payload: {
          userId: user.id,
          previousAvatarUrl: existingUser.avatarUrl,
          revertedToAvatarUrl: null,
          revertedBy: user.id,
          reason: reason ?? '用户恢复默认头像。',
          source: 'self_reset',
        },
      });

      return {
        user: this.toPublicUser(updatedUser),
        nextAction: 'updated',
      };
    }

    if ((existingUser.avatarUrl ?? '') === proposedAvatarUrl) {
      throw new BadRequestException('提交的头像链接与当前头像一致。');
    }

    const pendingRequest = await this.prisma.userAvatarChangeRequest.findFirst({
      where: {
        userId: user.id,
        status: 'PendingReview',
      },
      select: {
        id: true,
      },
    });

    if (pendingRequest) {
      throw new ConflictException('已有待审核的头像变更，请等待管理员处理后再提交。');
    }

    const request = await this.prisma.userAvatarChangeRequest.create({
      data: {
        userId: user.id,
        currentAvatarUrl: existingUser.avatarUrl,
        proposedAvatarUrl,
        reason,
      },
    });

    await this.eventBus.publish({
      type: 'UserAvatarChangeSubmitted',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: 'user',
      actorId: user.id,
      payload: {
        avatarChangeRequestId: request.id,
        userId: user.id,
        requestedBy: user.id,
        currentAvatarUrl: request.currentAvatarUrl,
        proposedAvatarUrl: request.proposedAvatarUrl ?? proposedAvatarUrl,
        source: 'image_url',
        status: 'PendingReview',
        ...(reason ? { reason } : {}),
      },
    });

    return {
      user: this.toPublicUser(existingUser),
      nextAction: 'pending_review',
      request: {
        id: request.id,
        status: request.status,
        currentAvatarUrl: request.currentAvatarUrl,
        proposedAvatarUrl: request.proposedAvatarUrl,
        reason: request.reason,
        createdAt: request.createdAt.toISOString(),
      },
    };
  }

  async listDevices(user: AuthenticatedUser) {
    const devices = await this.prisma.device.findMany({
      where: {
        userId: user.id,
      },
      orderBy: [{ revokedAt: 'asc' }, { updatedAt: 'desc' }],
      include: {
        sessions: {
          where: {
            revokedAt: null,
            expiresAt: {
              gt: new Date(),
            },
          },
          orderBy: {
            createdAt: 'desc',
          },
          select: {
            id: true,
            ipAddress: true,
            createdAt: true,
          },
        },
      },
    });

    return {
      devices: devices.map((device) => ({
        id: device.id,
        system: device.system,
        label: device.label,
        trustedUntil: device.trustedUntil?.toISOString() ?? null,
        revokedAt: device.revokedAt?.toISOString() ?? null,
        activeSessionCount: device.sessions.length,
        lastLoginIp: device.lastLoginIp,
        lastLoginIpRegion: this.readIpRegionJson(device.lastLoginIpRegion),
        lastLoginAt: device.lastLoginAt?.toISOString() ?? null,
        createdAt: device.createdAt.toISOString(),
        updatedAt: device.updatedAt.toISOString(),
      })),
    };
  }

  async revokeDevice(user: AuthenticatedUser, deviceId: string): Promise<{ ok: true }> {
    const device = await this.prisma.device.findFirst({
      where: {
        id: deviceId,
        userId: user.id,
      },
    });

    if (!device) {
      throw new NotFoundException('设备不存在或不属于当前账户。');
    }

    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.device.update({
        where: {
          id: device.id,
        },
        data: {
          revokedAt: now,
        },
      }),
      this.prisma.authSession.updateMany({
        where: {
          userId: user.id,
          deviceId: device.id,
          revokedAt: null,
        },
        data: {
          revokedAt: now,
        },
      }),
    ]);

    await this.eventBus.publish({
      type: 'LoginDeviceSignedOut',
      eventId: randomUUID(),
      occurredAt: now.toISOString(),
      actorType: 'user',
      actorId: user.id,
      payload: {
        userId: user.id,
        deviceId: device.id,
        reason: 'user_revoked',
      },
    });

    return {
      ok: true,
    };
  }

  async deleteDevice(user: AuthenticatedUser, deviceId: string): Promise<{ ok: true }> {
    const device = await this.prisma.device.findFirst({
      where: {
        id: deviceId,
        userId: user.id,
      },
    });

    if (!device) {
      throw new NotFoundException('设备不存在或不属于当前账户。');
    }

    if (!device.revokedAt) {
      throw new ConflictException('只能删除已下线的设备，请先下线该设备。');
    }

    await this.prisma.$transaction([
      this.prisma.authSession.updateMany({
        where: {
          userId: user.id,
          deviceId: device.id,
          revokedAt: null,
        },
        data: {
          revokedAt: new Date(),
        },
      }),
      this.prisma.device.delete({
        where: {
          id: device.id,
        },
      }),
    ]);

    return {
      ok: true,
    };
  }

  async listDeviceLoginApprovals(user: AuthenticatedUser): Promise<{
    approvals: Array<
      LoginDeviceApprovalResult & {
        ipAddress: string | null;
        ipRegion: IpRegion | null;
        createdAt: string;
      }
    >;
  }> {
    await this.expirePendingDeviceLoginApprovals(user.id);

    const approvals = await this.prisma.deviceLoginApproval.findMany({
      where: {
        userId: user.id,
        status: 'pending',
        expiresAt: {
          gt: new Date(),
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
    const ipRegions = await this.ipRegionService.resolveMany(
      approvals.map((approval) => approval.ipAddress),
    );

    return {
      approvals: approvals.map((approval) => ({
        ...this.toLoginDeviceApproval(approval),
        ipAddress: approval.ipAddress,
        ipRegion: approval.ipAddress ? (ipRegions.get(approval.ipAddress) ?? null) : null,
        createdAt: approval.createdAt.toISOString(),
      })),
    };
  }

  async approveDeviceLoginApproval(
    user: AuthenticatedUser,
    approvalId: string,
  ): Promise<{ approval: LoginDeviceApprovalResult }> {
    const approval = await this.readPendingDeviceLoginApproval(user.id, approvalId);
    const now = new Date();
    const updatedApproval = await this.prisma.deviceLoginApproval.update({
      where: {
        id: approval.id,
      },
      data: {
        status: 'approved',
        respondedAt: now,
      },
    });

    await this.eventBus.publish({
      type: 'DeviceLoginApprovalApproved',
      eventId: randomUUID(),
      occurredAt: now.toISOString(),
      actorType: 'user',
      actorId: user.id,
      payload: {
        approvalId: updatedApproval.id,
        userId: updatedApproval.userId,
        approvedBy: user.id,
      },
    });

    return {
      approval: this.toLoginDeviceApproval(updatedApproval),
    };
  }

  async rejectDeviceLoginApproval(
    user: AuthenticatedUser,
    approvalId: string,
  ): Promise<{ approval: LoginDeviceApprovalResult }> {
    const approval = await this.readPendingDeviceLoginApproval(user.id, approvalId);
    const now = new Date();
    const updatedApproval = await this.prisma.deviceLoginApproval.update({
      where: {
        id: approval.id,
      },
      data: {
        status: 'rejected',
        respondedAt: now,
      },
    });

    await this.eventBus.publish({
      type: 'DeviceLoginApprovalRejected',
      eventId: randomUUID(),
      occurredAt: now.toISOString(),
      actorType: 'user',
      actorId: user.id,
      payload: {
        approvalId: updatedApproval.id,
        userId: updatedApproval.userId,
        rejectedBy: user.id,
      },
    });

    return {
      approval: this.toLoginDeviceApproval(updatedApproval),
    };
  }

  async checkServerRegistration(challengeId: string): Promise<{
    status: 'waiting' | 'verified' | 'rotated' | 'expired';
    user: PublicUser;
    sessionReady?: boolean;
    challenge?: {
      id: string;
      code: string;
      expiresAt: string;
      serverId: string;
    };
  }> {
    const challenge = await this.prisma.serverVerificationChallenge.findUnique({
      where: {
        id: challengeId,
      },
      include: {
        user: true,
      },
    });

    if (!challenge) {
      throw new BadRequestException('服务器验证请求不存在。');
    }

    if (challenge.purpose !== 'registration') {
      throw new BadRequestException('服务器验证请求类型不匹配。');
    }

    if (challenge.status !== 'active') {
      return {
        status: challenge.status === 'verified' ? 'verified' : 'waiting',
        user: this.toPublicUser(challenge.user),
      };
    }

    if (challenge.expiresAt <= new Date()) {
      await this.prisma.serverVerificationChallenge.update({
        where: {
          id: challenge.id,
        },
        data: {
          status: 'expired',
        },
      });

      return {
        status: 'expired',
        user: this.toPublicUser(challenge.user),
      };
    }

    const messages = await this.fetchChatMessagesOrThrow(challenge.lastCheckedChatId + 1);
    const nextLastCheckedChatId = messages.reduce(
      (latest, message) => Math.max(latest, readBdslmChatMessageId(message)),
      challenge.lastCheckedChatId,
    );
    const matchingMessages = messages.filter(
      (message) => readBdslmChatSender(message) === challenge.serverId,
    );

    for (const message of matchingMessages) {
      if (
        await this.secretHash.verifySecret(
          readBdslmChatContent(message),
          challenge.codeHash,
          'server-verification-code',
        )
      ) {
        await this.ensureServerAccountAvailable(challenge.serverId, challenge.userId);

        const user = await this.prisma.user.update({
          where: {
            id: challenge.userId,
          },
          data: {
            status: 'Active',
            serverAccountVerified: true,
            serverAccountName: challenge.serverId,
            serverChallenges: {
              update: {
                where: {
                  id: challenge.id,
                },
                data: {
                  status: 'verified',
                  lastCheckedChatId: nextLastCheckedChatId,
                },
              },
            },
          },
        });

        await this.eventBus.publish({
          type: 'ServerAccountVerified',
          eventId: randomUUID(),
          occurredAt: new Date().toISOString(),
          actorType: 'user',
          actorId: user.id,
          payload: {
            userId: user.id,
            serverId: challenge.serverId,
            verificationId: challenge.id,
          },
        });

        await this.eventBus.publish({
          type: 'UserRegistered',
          eventId: randomUUID(),
          occurredAt: new Date().toISOString(),
          actorType: 'user',
          actorId: user.id,
          payload: {
            userId: user.id,
            loginIdentifierType: 'username',
            registrationPath: 'server_account_verified',
          },
        });

        return {
          status: 'verified',
          user: this.toPublicUser(user),
          sessionReady: true,
        };
      }
    }

    if (matchingMessages.length > 0) {
      const rotated = await this.rotateServerVerificationCode(
        challenge,
        nextLastCheckedChatId,
        'chat_mismatch',
      );
      return {
        status: 'rotated',
        user: this.toPublicUser(challenge.user),
        challenge: rotated,
      };
    }

    await this.prisma.serverVerificationChallenge.update({
      where: {
        id: challenge.id,
      },
      data: {
        lastCheckedChatId: nextLastCheckedChatId,
      },
    });

    return {
      status: 'waiting',
      user: this.toPublicUser(challenge.user),
    };
  }

  async checkDeviceLoginVerification(
    challengeId: string,
    dto: LoginDto,
    request?: ApiRequestLike,
  ): Promise<LoginResult> {
    const identifier = dto.identifier.trim();
    const isEmail = identifier.includes('@');
    const challenge = await this.prisma.serverVerificationChallenge.findUnique({
      where: {
        id: challengeId,
      },
      include: {
        user: true,
      },
    });

    if (!challenge) {
      throw new BadRequestException('新设备验证请求不存在。');
    }

    if (challenge.purpose !== 'login_device') {
      throw new BadRequestException('服务器验证请求类型不匹配。');
    }

    const user = challenge.user;
    const identifierMatches = isEmail
      ? user.email === identifier.toLowerCase()
      : user.username === identifier;
    if (
      !identifierMatches ||
      !(await this.secretHash.verifySecret(dto.password, user.passwordHash, 'password'))
    ) {
      throw new UnauthorizedException('用户名、邮箱或密码不正确。');
    }

    if (user.status !== 'Active') {
      throw new UnauthorizedException('账户尚未激活，请等待审核或完成服务器验证。');
    }

    if (challenge.status !== 'active') {
      if (challenge.status === 'verified') {
        throw new UnauthorizedException('这次新设备验证已经完成，请重新登录。');
      }

      return {
        user: this.toPublicUser(user),
        loginIdentifierType: isEmail ? 'email' : 'username',
        device: null,
        nextAction: 'verify_new_device',
        challenge: {
          id: challenge.id,
          serverId: challenge.serverId,
          code: '',
          expiresAt: challenge.expiresAt.toISOString(),
        },
      };
    }

    if (challenge.expiresAt <= new Date()) {
      await this.prisma.serverVerificationChallenge.update({
        where: {
          id: challenge.id,
        },
        data: {
          status: 'expired',
        },
      });

      throw new UnauthorizedException('新设备验证码已过期，请重新登录并获取新验证码。');
    }

    const messages = await this.fetchChatMessagesOrThrow(challenge.lastCheckedChatId + 1);
    const nextLastCheckedChatId = messages.reduce(
      (latest, message) => Math.max(latest, readBdslmChatMessageId(message)),
      challenge.lastCheckedChatId,
    );
    const matchingMessages = messages.filter(
      (message) => readBdslmChatSender(message) === challenge.serverId,
    );

    for (const message of matchingMessages) {
      if (
        await this.secretHash.verifySecret(
          readBdslmChatContent(message),
          challenge.codeHash,
          'server-verification-code',
        )
      ) {
        await this.prisma.serverVerificationChallenge.update({
          where: {
            id: challenge.id,
          },
          data: {
            status: 'verified',
            lastCheckedChatId: nextLastCheckedChatId,
          },
        });

        const deviceState = await this.readLoginDeviceState(user.id, dto, request);
        const device = await this.recordLoginDevice(user.id, dto, request);
        if (device) {
          await this.completePendingDeviceLoginApprovals(
            user.id,
            deviceState.fingerprintHash,
            device.id,
          );
        }

        if (device) {
          await this.eventBus.publish({
            type: 'DeviceLoginVerified',
            eventId: randomUUID(),
            occurredAt: new Date().toISOString(),
            actorType: 'user',
            actorId: user.id,
            payload: {
              userId: user.id,
              deviceId: device.id,
              serverId: challenge.serverId,
              verificationId: challenge.id,
            },
          });
        }

        await this.eventBus.publish({
          type: 'UserLoggedIn',
          eventId: randomUUID(),
          occurredAt: new Date().toISOString(),
          actorType: 'user',
          actorId: user.id,
          payload: {
            userId: user.id,
            ...(device ? { deviceId: device.id } : {}),
          },
        });

        return {
          user: this.toPublicUser(user),
          loginIdentifierType: isEmail ? 'email' : 'username',
          device,
          nextAction: 'authenticated',
        };
      }
    }

    if (matchingMessages.length > 0) {
      const rotated = await this.rotateServerVerificationCode(
        challenge,
        nextLastCheckedChatId,
        'chat_mismatch',
      );
      return {
        user: this.toPublicUser(user),
        loginIdentifierType: isEmail ? 'email' : 'username',
        device: null,
        nextAction: 'verify_new_device',
        challenge: rotated,
      };
    }

    await this.prisma.serverVerificationChallenge.update({
      where: {
        id: challenge.id,
      },
      data: {
        lastCheckedChatId: nextLastCheckedChatId,
      },
    });

    return {
      user: this.toPublicUser(user),
      loginIdentifierType: isEmail ? 'email' : 'username',
      device: null,
      nextAction: 'verify_new_device',
      challenge: {
        id: challenge.id,
        serverId: challenge.serverId,
        code: '',
        expiresAt: challenge.expiresAt.toISOString(),
      },
    };
  }

  async checkDeviceLoginApproval(
    approvalId: string,
    dto: LoginDto,
    request?: ApiRequestLike,
  ): Promise<LoginResult> {
    const identifier = dto.identifier.trim();
    const isEmail = identifier.includes('@');
    const approval = await this.prisma.deviceLoginApproval.findUnique({
      where: {
        id: approvalId,
      },
      include: {
        user: true,
      },
    });

    if (!approval) {
      throw new BadRequestException('新设备确认请求不存在。');
    }

    const user = approval.user;
    const identifierMatches = isEmail
      ? user.email === identifier.toLowerCase()
      : user.username === identifier;
    if (
      !identifierMatches ||
      !(await this.secretHash.verifySecret(dto.password, user.passwordHash, 'password'))
    ) {
      throw new UnauthorizedException('用户名、邮箱或密码不正确。');
    }

    if (user.status !== 'Active') {
      throw new UnauthorizedException('账户尚未激活，请等待审核或完成服务器验证。');
    }

    const deviceState = await this.readLoginDeviceState(user.id, dto, request);
    if (deviceState.fingerprintHash !== approval.fingerprintHash) {
      throw new UnauthorizedException('这次确认请求不属于当前设备，请重新登录发起新的确认。');
    }

    const now = new Date();
    if (approval.status === 'pending') {
      if (approval.expiresAt <= now) {
        await this.expirePendingDeviceLoginApprovals(user.id);
        throw new UnauthorizedException('新设备确认请求已过期，请重新登录。');
      }

      return {
        user: this.toPublicUser(user),
        loginIdentifierType: isEmail ? 'email' : 'username',
        device: null,
        nextAction: 'verify_new_device',
        approval: this.toLoginDeviceApproval(approval),
      };
    }

    if (approval.status === 'rejected') {
      throw new UnauthorizedException('新设备登录已被拒绝。');
    }

    if (approval.status === 'expired') {
      throw new UnauthorizedException('新设备确认请求已过期，请重新登录。');
    }

    if (approval.status === 'completed') {
      throw new UnauthorizedException('这次新设备确认已经完成，请重新登录。');
    }

    if (approval.expiresAt <= now) {
      await this.prisma.deviceLoginApproval.update({
        where: {
          id: approval.id,
        },
        data: {
          status: 'expired',
          respondedAt: now,
        },
      });
      throw new UnauthorizedException('新设备确认请求已过期，请重新登录。');
    }

    const device = await this.recordLoginDevice(user.id, dto, request);
    await this.prisma.deviceLoginApproval.update({
      where: {
        id: approval.id,
      },
      data: {
        status: 'completed',
        respondedAt: now,
      },
    });

    if (device) {
      await this.eventBus.publish({
        type: 'DeviceLoginApprovalCompleted',
        eventId: randomUUID(),
        occurredAt: now.toISOString(),
        actorType: 'user',
        actorId: user.id,
        payload: {
          approvalId: approval.id,
          userId: user.id,
          deviceId: device.id,
        },
      });
    }

    await this.eventBus.publish({
      type: 'UserLoggedIn',
      eventId: randomUUID(),
      occurredAt: now.toISOString(),
      actorType: 'user',
      actorId: user.id,
      payload: {
        userId: user.id,
        ...(device ? { deviceId: device.id } : {}),
      },
    });

    return {
      user: this.toPublicUser(user),
      loginIdentifierType: isEmail ? 'email' : 'username',
      device,
      nextAction: 'authenticated',
    };
  }

  private async ensureUniqueIdentity(username: string, email: string): Promise<void> {
    const existingUsers = await this.prisma.user.findMany({
      where: {
        OR: [{ username }, { email }],
      },
      select: {
        id: true,
        username: true,
        email: true,
        status: true,
        serverAccountName: true,
      },
    });

    if (existingUsers.length === 0) {
      return;
    }

    const activeUsernameConflict = existingUsers.find(
      (existingUser) => existingUser.status !== 'Deleted' && existingUser.username === username,
    );
    if (activeUsernameConflict) {
      throw new ConflictException('用户名已被占用。');
    }

    const activeEmailConflict = existingUsers.find(
      (existingUser) => existingUser.status !== 'Deleted' && existingUser.email === email,
    );
    if (activeEmailConflict) {
      throw new ConflictException('邮箱已被占用。');
    }

    const released = await this.releaseDeletedIdentityConflicts(existingUsers);
    if (released) {
      await this.ensureUniqueIdentity(username, email);
      return;
    }

    if (existingUsers.some((existingUser) => existingUser.username === username)) {
      throw new ConflictException('用户名已被占用。');
    }

    throw new ConflictException('邮箱已被占用。');
  }

  private async releaseDeletedIdentityConflicts(
    users: Array<{
      id: string;
      username: string;
      email: string;
      status: string;
      serverAccountName: string | null;
    }>,
  ): Promise<boolean> {
    let released = false;

    for (const user of users) {
      if (user.status !== 'Deleted') {
        continue;
      }

      const deletedIdentity = createDeletedUserIdentity(user.id);
      if (user.username === deletedIdentity.username && user.email === deletedIdentity.email) {
        continue;
      }

      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: {
            id: user.id,
          },
          data: {
            username: deletedIdentity.username,
            email: deletedIdentity.email,
            passwordHash: deletedIdentity.passwordHash,
            pinHash: null,
            reviewInfo: null,
            reviewRejectedReason: 'identity_released',
            registrationIp: null,
            registrationIpRegion: Prisma.JsonNull,
            serverAccountName: null,
            serverAccountVerified: false,
          },
        });

        await anonymizeUserAuditLogs(tx, user, deletedIdentity);
      });

      released = true;
    }

    return released;
  }

  private async ensureServerAccountAvailable(
    serverId: string,
    allowedUserId?: string,
  ): Promise<void> {
    const existing = await this.prisma.user.findFirst({
      where: {
        serverAccountName: serverId,
        serverAccountVerified: true,
        ...(allowedUserId ? { id: { not: allowedUserId } } : {}),
      },
      select: {
        id: true,
      },
    });

    if (existing) {
      throw new ConflictException('这个服务器 ID 已经绑定到其他账户。');
    }
  }

  private async readLoginDeviceState(
    userId: string,
    dto: LoginDto,
    request: ApiRequestLike | undefined,
  ): Promise<LoginDeviceState> {
    const system = dto.deviceSystem ?? this.detectDeviceSystem(request);
    const label = (dto.deviceLabel?.trim() || this.defaultDeviceLabel(system, request)).slice(
      0,
      80,
    );
    const clientDeviceId = dto.clientDeviceId?.trim() || this.createFallbackClientDeviceId(request);
    const fingerprintHash = this.hashDeviceFingerprint(userId, clientDeviceId);
    const trustedUntil = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30);
    const lastLoginIp = request ? readClientIp(request) : null;
    const lastLoginIpRegion = lastLoginIp ? await this.ipRegionService.resolve(lastLoginIp) : null;
    const lastLoginAt = new Date();

    const existingDevice =
      (await this.prisma.device.findUnique({
        where: {
          userId_fingerprintHash: {
            userId,
            fingerprintHash,
          },
        },
      })) ?? (await this.findAndMigrateLegacyDevice(userId, clientDeviceId, fingerprintHash));

    const activeDeviceCount = await this.prisma.device.count({
      where: {
        userId,
        system,
        revokedAt: null,
      },
    });

    const activeSessionDeviceCount = await this.prisma.authSession.count({
      where: {
        userId,
        revokedAt: null,
        expiresAt: {
          gt: new Date(),
        },
        device: {
          is: {
            revokedAt: null,
          },
        },
      },
    });

    return {
      system,
      label,
      fingerprintHash,
      trustedUntil,
      lastLoginIp,
      lastLoginIpRegion,
      lastLoginAt,
      existingDevice,
      activeDeviceCount,
      activeSessionDeviceCount,
    };
  }

  private requiresNewDeviceVerification(deviceState: LoginDeviceState): boolean {
    if (deviceState.existingDevice && !deviceState.existingDevice.revokedAt) {
      return false;
    }

    if (deviceState.activeDeviceCount === 0) {
      return false;
    }

    return deviceState.activeDeviceCount > 0;
  }

  private async createDeviceLoginApproval(
    userId: string,
    deviceState: LoginDeviceState,
    request: ApiRequestLike | undefined,
  ): Promise<LoginDeviceApprovalResult> {
    await this.expirePendingDeviceLoginApprovals(userId);

    const existingApproval = await this.prisma.deviceLoginApproval.findFirst({
      where: {
        userId,
        fingerprintHash: deviceState.fingerprintHash,
        status: 'pending',
        expiresAt: {
          gt: new Date(),
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    if (existingApproval) {
      return this.toLoginDeviceApproval(existingApproval);
    }

    const expiresAt = new Date(Date.now() + DEVICE_LOGIN_APPROVAL_TTL_MS);
    const approval = await this.prisma.deviceLoginApproval.create({
      data: {
        userId,
        fingerprintHash: deviceState.fingerprintHash,
        deviceSystem: deviceState.system,
        deviceLabel: deviceState.label,
        ipAddress: request ? readClientIp(request) : null,
        expiresAt,
      },
    });

    await this.eventBus.publish({
      type: 'DeviceLoginApprovalRequested',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: 'system',
      actorId: 'system',
      payload: {
        approvalId: approval.id,
        userId,
        deviceSystem: approval.deviceSystem,
        ...(approval.deviceLabel ? { deviceLabel: approval.deviceLabel } : {}),
        expiresAt: approval.expiresAt.toISOString(),
      },
    });

    return this.toLoginDeviceApproval(approval);
  }

  private async readPendingDeviceLoginApproval(userId: string, approvalId: string) {
    const approval = await this.prisma.deviceLoginApproval.findFirst({
      where: {
        id: approvalId,
        userId,
      },
    });

    if (!approval) {
      throw new NotFoundException('新设备确认请求不存在或不属于当前账户。');
    }

    if (approval.status !== 'pending') {
      throw new BadRequestException('这次新设备确认请求已经处理过。');
    }

    if (approval.expiresAt <= new Date()) {
      await this.expirePendingDeviceLoginApprovals(userId);
      throw new BadRequestException('新设备确认请求已过期，请让新设备重新登录。');
    }

    return approval;
  }

  private async expirePendingDeviceLoginApprovals(userId?: string): Promise<void> {
    const now = new Date();
    const expiringApprovals = await this.prisma.deviceLoginApproval.findMany({
      where: {
        ...(userId ? { userId } : {}),
        status: 'pending',
        expiresAt: {
          lte: now,
        },
      },
      select: {
        id: true,
        userId: true,
      },
    });

    if (expiringApprovals.length === 0) {
      return;
    }

    await Promise.all(
      expiringApprovals.map(async (approval) => {
        const transition = await this.prisma.deviceLoginApproval.updateMany({
          where: {
            id: approval.id,
            status: 'pending',
            expiresAt: {
              lte: now,
            },
          },
          data: {
            status: 'expired',
            respondedAt: now,
          },
        });

        if (transition.count === 0) {
          return;
        }

        await this.eventBus.publish({
          type: 'DeviceLoginApprovalExpired',
          eventId: randomUUID(),
          occurredAt: now.toISOString(),
          actorType: 'system',
          actorId: 'system',
          payload: {
            approvalId: approval.id,
            userId: approval.userId,
            expiredAt: now.toISOString(),
          },
        });
      }),
    );
  }

  private async completePendingDeviceLoginApprovals(
    userId: string,
    fingerprintHash: string,
    deviceId: string,
  ): Promise<void> {
    const approvals = await this.prisma.deviceLoginApproval.findMany({
      where: {
        userId,
        fingerprintHash,
        status: 'pending',
      },
      select: {
        id: true,
      },
    });

    if (approvals.length === 0) {
      return;
    }

    const now = new Date();
    await Promise.all(
      approvals.map(async (approval) => {
        const transition = await this.prisma.deviceLoginApproval.updateMany({
          where: {
            id: approval.id,
            status: 'pending',
          },
          data: {
            status: 'completed',
            respondedAt: now,
          },
        });

        if (transition.count === 0) {
          return;
        }

        await this.eventBus.publish({
          type: 'DeviceLoginApprovalCompleted',
          eventId: randomUUID(),
          occurredAt: now.toISOString(),
          actorType: 'user',
          actorId: userId,
          payload: {
            approvalId: approval.id,
            userId,
            deviceId,
          },
        });
      }),
    );
  }

  private toLoginDeviceApproval(approval: {
    id: string;
    deviceSystem: DeviceSystem;
    deviceLabel: string | null;
    expiresAt: Date;
  }): LoginDeviceApprovalResult {
    return {
      id: approval.id,
      deviceSystem: approval.deviceSystem,
      deviceLabel: approval.deviceLabel,
      expiresAt: approval.expiresAt.toISOString(),
    };
  }

  private async validateOptionalAccountVerificationRedirect(
    dto: AccountVerificationContextDto,
  ): Promise<AccountVerificationRedirectResult | null> {
    const hasExternalRedirect = Boolean(dto.client_id?.trim() || dto.redirect_uri?.trim());
    if (!hasExternalRedirect) {
      return null;
    }

    return this.validateLoginRedirect(dto);
  }

  private normalizeAccountVerificationPurpose(value: string | undefined): string | undefined {
    const trimmedValue = value?.trim();

    return trimmedValue || undefined;
  }

  private createAccountVerificationCallbackUrl(
    redirect: AccountVerificationRedirectResult | null,
    method: VerificationMethod,
    purpose: string | undefined,
  ): string | null {
    if (!redirect) {
      return null;
    }

    const url = new URL(redirect.redirectUri);
    if (redirect.state) {
      url.searchParams.set('state', redirect.state);
    }

    url.searchParams.set('ldpass_verification', 'ok');
    url.searchParams.set('ldpass_method', method);
    if (purpose) {
      url.searchParams.set('ldpass_purpose', purpose);
    }

    return url.toString();
  }

  private async publishExternalAccountVerificationSucceeded(input: {
    userId: string;
    method: VerificationMethod;
    redirect: AccountVerificationRedirectResult | null;
    purpose: string | undefined;
    verificationId: string;
  }): Promise<void> {
    await this.eventBus.publish({
      type: 'ExternalAccountVerificationSucceeded',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: 'user',
      actorId: input.userId,
      payload: {
        userId: input.userId,
        method: input.method,
        ...(input.redirect ? { clientId: input.redirect.clientApplication.clientId } : {}),
        ...(input.purpose ? { purpose: input.purpose } : {}),
        verificationId: input.verificationId,
      },
    });
  }

  private async createServerVerificationChallenge(
    userId: string,
    serverId: string,
    purpose: ServerVerificationPurpose,
    reference?: {
      referenceType?: string | null;
      referenceId?: string | null;
    },
  ): Promise<{
    id: string;
    code: string;
    expiresAt: string;
    serverId: string;
  }> {
    const lastCheckedChatId = await this.readLatestChatId();
    const code = this.createReadableCode();
    const expiresAt = new Date(Date.now() + SERVER_VERIFICATION_TTL_MS);
    const challenge = await this.prisma.serverVerificationChallenge.create({
      data: {
        userId,
        serverId,
        purpose,
        codeHash: await this.secretHash.hashSecret(code, 'server-verification-code'),
        lastCheckedChatId,
        expiresAt,
        referenceType: reference?.referenceType ?? null,
        referenceId: reference?.referenceId ?? null,
      },
    });

    await this.eventBus.publish({
      type: 'ServerVerificationCodeIssued',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: purpose === 'login_device' ? 'system' : 'user',
      actorId: purpose === 'login_device' ? 'system' : userId,
      payload: {
        userId,
        serverId,
        verificationId: challenge.id,
        expiresAt: expiresAt.toISOString(),
        purpose,
      },
    });

    return {
      id: challenge.id,
      code,
      expiresAt: expiresAt.toISOString(),
      serverId,
    };
  }

  private async recordLoginDevice(
    userId: string,
    dto: LoginDto,
    request: ApiRequestLike | undefined,
  ): Promise<LoginDeviceResult | null> {
    const {
      system,
      label,
      fingerprintHash,
      trustedUntil,
      lastLoginIp,
      lastLoginIpRegion,
      lastLoginAt,
      existingDevice,
      activeDeviceCount,
    } = await this.readLoginDeviceState(userId, dto, request);
    const lastLoginIpRegionJson = lastLoginIpRegion
      ? this.toIpRegionJson(lastLoginIpRegion)
      : Prisma.JsonNull;
    const loginSnapshotData = {
      system,
      label,
      trustedUntil,
      lastLoginIp,
      lastLoginIpRegion: lastLoginIpRegionJson,
      lastLoginAt,
    };

    if (existingDevice && !existingDevice.revokedAt) {
      const updatedDevice = await this.prisma.device.update({
        where: {
          id: existingDevice.id,
        },
        data: loginSnapshotData,
      });

      await this.publishLoginDeviceRecorded({
        userId,
        deviceId: updatedDevice.id,
        deviceSystem: updatedDevice.system,
        deviceLabel: updatedDevice.label,
        lastLoginIp,
        lastLoginIpRegion,
        lastLoginAt,
        isNew: false,
      });

      return {
        id: updatedDevice.id,
        system: updatedDevice.system,
        label: updatedDevice.label,
        trustedUntil: updatedDevice.trustedUntil,
        lastLoginIp,
        lastLoginIpRegion,
        lastLoginAt: updatedDevice.lastLoginAt,
        isNew: false,
      };
    }

    const recorded = await this.prisma.$transaction(async (tx) => {
      let replacedDeviceId: string | undefined;

      if (activeDeviceCount >= MAX_ACTIVE_DEVICES_PER_SYSTEM) {
        const oldestSameSystemDevice = await tx.device.findFirst({
          where: {
            userId,
            system,
            revokedAt: null,
          },
          orderBy: [{ lastLoginAt: 'asc' }, { createdAt: 'asc' }],
          select: {
            id: true,
          },
        });

        if (oldestSameSystemDevice) {
          replacedDeviceId = oldestSameSystemDevice.id;
          await tx.device.update({
            where: {
              id: oldestSameSystemDevice.id,
            },
            data: {
              revokedAt: lastLoginAt,
            },
          });
          await tx.authSession.updateMany({
            where: {
              userId,
              deviceId: oldestSameSystemDevice.id,
              revokedAt: null,
            },
            data: {
              revokedAt: lastLoginAt,
            },
          });
        }
      }

      const device = existingDevice
        ? await tx.device.update({
            where: {
              id: existingDevice.id,
            },
            data: {
              ...loginSnapshotData,
              revokedAt: null,
            },
          })
        : await tx.device.create({
            data: {
              userId,
              fingerprintHash,
              ...loginSnapshotData,
            },
          });

      return {
        device,
        replacedDeviceId,
      };
    });

    if (recorded.replacedDeviceId) {
      await this.eventBus.publish({
        type: 'LoginDeviceSignedOut',
        eventId: randomUUID(),
        occurredAt: lastLoginAt.toISOString(),
        actorType: 'system',
        actorId: 'system',
        payload: {
          userId,
          deviceId: recorded.replacedDeviceId,
          reason: 'device_limit',
          replacedByDeviceId: recorded.device.id,
        },
      });
    }

    await this.publishLoginDeviceRecorded({
      userId,
      deviceId: recorded.device.id,
      deviceSystem: recorded.device.system,
      deviceLabel: recorded.device.label,
      lastLoginIp,
      lastLoginIpRegion,
      lastLoginAt,
      isNew: true,
      ...(recorded.replacedDeviceId ? { replacedDeviceId: recorded.replacedDeviceId } : {}),
    });

    return {
      id: recorded.device.id,
      system: recorded.device.system,
      label: recorded.device.label,
      trustedUntil: recorded.device.trustedUntil,
      lastLoginIp,
      lastLoginIpRegion,
      lastLoginAt: recorded.device.lastLoginAt,
      isNew: true,
    };
  }

  private async publishLoginDeviceRecorded(input: {
    userId: string;
    deviceId: string;
    deviceSystem: DeviceSystem;
    deviceLabel: string | null;
    lastLoginIp: string | null;
    lastLoginIpRegion: IpRegion | null;
    lastLoginAt: Date;
    isNew: boolean;
    replacedDeviceId?: string;
  }): Promise<void> {
    await this.eventBus.publish({
      type: 'LoginDeviceRecorded',
      eventId: randomUUID(),
      occurredAt: input.lastLoginAt.toISOString(),
      actorType: 'user',
      actorId: input.userId,
      payload: {
        userId: input.userId,
        deviceId: input.deviceId,
        deviceSystem: input.deviceSystem,
        ...(input.deviceLabel ? { deviceLabel: input.deviceLabel } : {}),
        ...(input.lastLoginIp ? { lastLoginIp: input.lastLoginIp } : {}),
        ...(input.lastLoginIpRegion ? { lastLoginIpRegion: input.lastLoginIpRegion } : {}),
        lastLoginAt: input.lastLoginAt.toISOString(),
        isNew: input.isNew,
        ...(input.replacedDeviceId ? { replacedDeviceId: input.replacedDeviceId } : {}),
      },
    });
  }

  private hashDeviceFingerprint(userId: string, clientDeviceId: string): string {
    return this.hashDeviceFingerprintWithSecret(
      userId,
      clientDeviceId,
      this.readSessionSecrets().primary,
    );
  }

  private hashDeviceFingerprintWithSecret(
    userId: string,
    clientDeviceId: string,
    secret: string,
  ): string {
    return createHmac('sha256', secret)
      .update(`device:${userId}:${clientDeviceId}`)
      .digest('base64url');
  }

  /**
   * 会话 token 只使用主 SESSION_SECRET；旧值仅用于识别并迁移历史设备指纹，
   * 不参与任何登录态认证，避免旧占位符继续具备伪造会话的能力。
   */
  private readSessionSecrets(): { primary: string; legacy: string[] } {
    const primary = process.env.SESSION_SECRET;
    if (!primary) {
      throw new Error('SESSION_SECRET is not configured.');
    }

    const legacy = process.env.SESSION_SECRET_LEGACY?.trim();

    return {
      primary,
      legacy: legacy && legacy !== primary ? [legacy] : [],
    };
  }

  private async findAndMigrateLegacyDevice(
    userId: string,
    clientDeviceId: string,
    nextFingerprintHash: string,
  ): Promise<{ id: string; fingerprintHash: string; revokedAt: Date | null } | null> {
    for (const legacySecret of this.readSessionSecrets().legacy) {
      const legacyFingerprintHash = this.hashDeviceFingerprintWithSecret(
        userId,
        clientDeviceId,
        legacySecret,
      );

      const legacyDevice = await this.prisma.device.findUnique({
        where: {
          userId_fingerprintHash: {
            userId,
            fingerprintHash: legacyFingerprintHash,
          },
        },
        select: {
          id: true,
          fingerprintHash: true,
          revokedAt: true,
        },
      });

      if (!legacyDevice) {
        continue;
      }

      try {
        return await this.prisma.device.update({
          where: {
            id: legacyDevice.id,
          },
          data: {
            fingerprintHash: nextFingerprintHash,
          },
          select: {
            id: true,
            fingerprintHash: true,
            revokedAt: true,
          },
        });
      } catch {
        // 并发登录可能已经完成迁移，回读新指纹记录即可。
        const migratedDevice = await this.prisma.device.findUnique({
          where: {
            userId_fingerprintHash: {
              userId,
              fingerprintHash: nextFingerprintHash,
            },
          },
          select: {
            id: true,
            fingerprintHash: true,
            revokedAt: true,
          },
        });

        return migratedDevice ?? legacyDevice;
      }
    }

    return null;
  }

  private normalizeRedirectUri(value: string): string {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new BadRequestException('redirect_uri 必须是完整 URL。');
    }

    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new BadRequestException('redirect_uri 只支持 http 或 https。');
    }

    return url.toString();
  }

  private readRequestOrigin(request: ApiRequestLike): string | null {
    const origin = readHeader(request, 'origin');
    if (!origin) {
      return null;
    }

    try {
      return new URL(origin).origin;
    } catch {
      throw new BadRequestException('请求来源不是有效 Origin。');
    }
  }

  private readStringArray(value: unknown): string[] {
    if (!Array.isArray(value)) {
      return [];
    }

    return value.filter((item): item is string => typeof item === 'string');
  }

  private toIpRegionJson(region: IpRegion): Prisma.InputJsonObject {
    return {
      source: region.source,
      ...(region.country ? { country: region.country } : {}),
      ...(region.provinceOrState ? { provinceOrState: region.provinceOrState } : {}),
      ...(region.city ? { city: region.city } : {}),
      ...(region.address ? { address: region.address } : {}),
    };
  }

  private readIpRegionJson(value: unknown): IpRegion | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return null;
    }

    const source = this.readOptionalStringField(value, 'source') ?? 'stored-login-ip-region';
    const country = this.readOptionalStringField(value, 'country');
    const provinceOrState = this.readOptionalStringField(value, 'provinceOrState');
    const city = this.readOptionalStringField(value, 'city');
    const address = this.readOptionalStringField(value, 'address');

    return {
      source,
      ...(country ? { country } : {}),
      ...(provinceOrState ? { provinceOrState } : {}),
      ...(city ? { city } : {}),
      ...(address ? { address } : {}),
    };
  }

  private readOptionalStringField(value: object, key: string): string | undefined {
    const field = (value as Record<string, unknown>)[key];
    return typeof field === 'string' && field.trim() ? field : undefined;
  }

  private createFallbackClientDeviceId(request: ApiRequestLike | undefined): string {
    const userAgent = request
      ? (request.headers?.['user-agent'] ?? request.headers?.['User-Agent'] ?? '')
      : '';
    const ip = request ? readClientIp(request) : 'unknown';
    return `fallback:${String(userAgent)}:${ip}`;
  }

  private detectDeviceSystem(request: ApiRequestLike | undefined): DeviceSystem {
    const userAgent = request
      ? String(
          request.headers?.['user-agent'] ?? request.headers?.['User-Agent'] ?? '',
        ).toLowerCase()
      : '';

    if (userAgent.includes('android')) {
      return 'android';
    }

    if (userAgent.includes('iphone') || userAgent.includes('ipad') || userAgent.includes('ios')) {
      return 'ios';
    }

    if (userAgent.includes('windows')) {
      return 'windows';
    }

    if (userAgent.includes('mac os') || userAgent.includes('macintosh')) {
      return 'macos';
    }

    if (userAgent.includes('linux')) {
      return 'linux';
    }

    return 'other';
  }

  private defaultDeviceLabel(system: DeviceSystem, request: ApiRequestLike | undefined): string {
    const userAgent = request
      ? String(request.headers?.['user-agent'] ?? request.headers?.['User-Agent'] ?? '')
      : '';
    const labels: Record<DeviceSystem, string> = {
      android: 'Android 设备',
      ios: 'iOS 设备',
      windows: 'Windows 设备',
      macos: 'macOS 设备',
      linux: 'Linux 设备',
      other: '未知设备',
    };

    return userAgent ? `${labels[system]} · ${userAgent.slice(0, 36)}` : labels[system];
  }

  private createReadableCode(): string {
    return `LDPASS-${randomInt(100000, 1000000)}`;
  }

  private async readLatestChatId(): Promise<number> {
    const messages = await this.fetchChatMessagesOrThrow();
    return messages.reduce(
      (latest, message) => Math.max(latest, readBdslmChatMessageId(message)),
      -1,
    );
  }

  private async fetchChatMessagesOrThrow(start?: number) {
    try {
      return await this.bdslmClient.fetchChatMessages(start);
    } catch {
      throw new ServiceUnavailableException('暂时无法连接服务器聊天接口，请稍后再试。');
    }
  }

  private async rotateServerVerificationCode(
    challenge: {
      id: string;
      userId: string;
      serverId: string;
      purpose: ServerVerificationPurpose;
      expiresAt: Date;
      referenceType?: string | null;
      referenceId?: string | null;
    },
    lastCheckedChatId: number,
    reason: 'chat_mismatch' | 'manual_refresh' | 'expired' | 'rate_limit_retry',
  ): Promise<{
    id: string;
    code: string;
    expiresAt: string;
    serverId: string;
  }> {
    const code = this.createReadableCode();
    const expiresAt = new Date(Date.now() + SERVER_VERIFICATION_TTL_MS);

    const nextChallenge = await this.prisma.$transaction(async (tx) => {
      await tx.serverVerificationChallenge.update({
        where: {
          id: challenge.id,
        },
        data: {
          status: 'rotated',
          lastCheckedChatId,
        },
      });

      return tx.serverVerificationChallenge.create({
        data: {
          userId: challenge.userId,
          serverId: challenge.serverId,
          purpose: challenge.purpose,
          codeHash: await this.secretHash.hashSecret(code, 'server-verification-code'),
          lastCheckedChatId,
          expiresAt,
          referenceType: challenge.referenceType ?? null,
          referenceId: challenge.referenceId ?? null,
          rotatedFromId: challenge.id,
        },
      });
    });

    await this.eventBus.publish({
      type: 'ServerVerificationCodeRotated',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: 'system',
      actorId: 'system',
      payload: {
        userId: challenge.userId,
        serverId: challenge.serverId,
        verificationId: nextChallenge.id,
        previousVerificationId: challenge.id,
        reason,
        purpose: nextChallenge.purpose,
      },
    });

    await this.eventBus.publish({
      type: 'ServerVerificationCodeIssued',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: 'system',
      actorId: 'system',
      payload: {
        userId: challenge.userId,
        serverId: challenge.serverId,
        verificationId: nextChallenge.id,
        expiresAt: expiresAt.toISOString(),
        purpose: nextChallenge.purpose,
      },
    });

    return {
      id: nextChallenge.id,
      code,
      expiresAt: expiresAt.toISOString(),
      serverId: challenge.serverId,
    };
  }

  private toPublicUser(user: {
    id: string;
    username: string;
    email: string;
    role: string;
    status: string;
    reviewInfo?: string | null;
    reviewRejectedReason?: string | null;
    serverAccountName?: string | null;
    serverAccountVerified: boolean;
    avatarUrl?: string | null;
    expirationReminderDays: number;
    passwordHash: string;
  }): PublicUser {
    return {
      id: user.id,
      username: user.username,
      email: user.email,
      role: user.role,
      status: user.status,
      reviewInfo: user.reviewInfo ?? null,
      reviewRejectedReason: user.reviewRejectedReason ?? null,
      serverAccountName: user.serverAccountName ?? null,
      serverAccountVerified: user.serverAccountVerified,
      avatarUrl: this.resolveUserAvatarUrl(user),
      avatarFallbackUrl: this.resolveUserAvatarFallbackUrl(user),
      expirationReminderDays: user.expirationReminderDays,
      hasPassword: !isPasswordlessHash(user.passwordHash),
    };
  }

  private normalizeUserAvatarUrl(value: string | undefined): string | null {
    const trimmedValue = value?.trim() ?? '';
    if (!trimmedValue) {
      return null;
    }

    let url: URL;
    try {
      url = new URL(trimmedValue);
    } catch {
      throw new BadRequestException('头像链接格式不正确。');
    }

    if (url.protocol !== 'https:') {
      throw new BadRequestException('头像链接必须使用 HTTPS。');
    }

    if (!/\.(png|jpe?g|webp|gif|avif)$/i.test(url.pathname)) {
      throw new BadRequestException('头像链接只支持 png、jpg、jpeg、webp、gif 或 avif 图片。');
    }

    return url.toString();
  }

  private resolveUserAvatarUrl(user: {
    avatarUrl?: string | null;
    serverAccountName?: string | null;
    serverAccountVerified: boolean;
  }): string | null {
    return (
      user.avatarUrl ??
      this.buildMinecraftAvatarUrl(
        user.serverAccountName,
        user.serverAccountVerified,
        'minotar-helm',
      )
    );
  }

  private resolveUserAvatarFallbackUrl(user: {
    serverAccountName?: string | null;
    serverAccountVerified: boolean;
  }): string | null {
    return this.buildMinecraftAvatarUrl(
      user.serverAccountName,
      user.serverAccountVerified,
      'minotar-avatar',
    );
  }

  private buildMinecraftAvatarUrl(
    serverAccountName: string | null | undefined,
    verified: boolean,
    provider: 'minotar-helm' | 'minotar-avatar',
  ): string | null {
    const normalizedName = serverAccountName?.trim();
    if (!verified || !normalizedName) {
      return null;
    }

    const encodedName = encodeURIComponent(normalizedName);
    return provider === 'minotar-helm'
      ? `https://minotar.net/helm/${encodedName}`
      : `https://minotar.net/avatar/${encodedName}/64.png`;
  }
}
