import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '../../framework.js';
import { Prisma } from '@ldpass/database';
import { PrismaService } from '../database/prisma.service.js';

/**
 * 管理员自助生成的远程接口 Token。
 *
 * 安全约定：
 * - 明文只在创建响应里返回一次，数据库只保存 SHA-256 哈希；
 * - 列表、审计和日志只展示前缀，不保存或返回哈希；
 * - Token 不复制权限快照，每次鉴权都读取 Owner 当前角色与状态：
 *   Owner 被停用、降级为普通用户或删除后，Token 立即失效。
 */
export const ADMIN_API_TOKEN_PREFIX = 'ldpass_admin_';
export const ADMIN_API_TOKEN_HEADER = 'x-ldpass-admin-token';
export const ADMIN_API_TOKEN_MIN_LENGTH = ADMIN_API_TOKEN_PREFIX.length + 24;
export const ADMIN_API_TOKEN_EXPIRES_IN_DAYS_MAX = 3650;
const tokenPrefixLength = ADMIN_API_TOKEN_PREFIX.length + 8;
const usageTouchIntervalMs = 60 * 1000;

@Injectable()
export class AdminApiTokenService {
  constructor(private readonly prisma: PrismaService) {}

  async listTokens(ownerUserId?: string): Promise<AdminApiTokenWithOwner[]> {
    return this.prisma.adminApiToken.findMany({
      where: ownerUserId ? { ownerUserId } : {},
      include: {
        owner: {
          select: {
            id: true,
            username: true,
            role: true,
            status: true,
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
  }

  async findTokenById(id: string): Promise<AdminApiTokenWithOwner | null> {
    return this.prisma.adminApiToken.findUnique({
      where: {
        id,
      },
      include: {
        owner: {
          select: {
            id: true,
            username: true,
            role: true,
            status: true,
          },
        },
      },
    });
  }

  async createToken(input: {
    name: string;
    ownerUserId: string;
    createdById: string;
    expiresInDays?: number;
  }): Promise<{ record: AdminApiTokenWithOwner; token: string }> {
    const token = `${ADMIN_API_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const expiresAt =
      input.expiresInDays && input.expiresInDays > 0
        ? new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000)
        : null;
    const record = await this.prisma.adminApiToken.create({
      data: {
        name: normalizeAdminApiTokenName(input.name),
        tokenPrefix: `${token.slice(0, tokenPrefixLength)}…`,
        tokenHash: hashAdminApiToken(token),
        ownerUserId: input.ownerUserId,
        createdById: input.createdById,
        expiresAt,
      },
      include: {
        owner: {
          select: {
            id: true,
            username: true,
            role: true,
            status: true,
          },
        },
      },
    });

    return { record, token };
  }

  /**
   * 按明文 Token 查找仍可用的记录（格式、撤销、过期）。
   * 是否允许该 Owner 继续作为管理员，由调用方根据 owner 当前状态/角色判断。
   */
  async resolveToken(token: string): Promise<AdminApiTokenWithOwner | null> {
    const record = await this.findTokenRecord(token);
    if (!record || record.revokedAt) {
      return null;
    }

    if (record.expiresAt && record.expiresAt.getTime() <= Date.now()) {
      return null;
    }

    return record;
  }

  /**
   * 按明文 Token 查找本地记录，不判断撤销/过期。
   * 本地管理员 Token 登录用它区分“本地已有但已失效”与“本地没有、需要向生产端校验”。
   */
  async findTokenRecord(token: string): Promise<AdminApiTokenWithOwner | null> {
    if (!isPlausibleAdminApiToken(token)) {
      return null;
    }

    return this.prisma.adminApiToken.findUnique({
      where: {
        tokenHash: hashAdminApiToken(token),
      },
      include: {
        owner: {
          select: {
            id: true,
            username: true,
            role: true,
            status: true,
          },
        },
      },
    });
  }

  async revokeToken(id: string, actorId: string): Promise<AdminApiTokenWithOwner | null> {
    const existing = await this.findTokenById(id);
    if (!existing) {
      return null;
    }
    if (existing.revokedAt) {
      return existing;
    }

    return this.prisma.adminApiToken.update({
      where: {
        id,
      },
      data: {
        revokedAt: new Date(),
        revokedById: actorId,
      },
      include: {
        owner: {
          select: {
            id: true,
            username: true,
            role: true,
            status: true,
          },
        },
      },
    });
  }

  /** 最后使用时间最多每分钟写一次，避免每个请求都写数据库。 */
  async touchToken(record: { id: string; lastUsedAt: Date | null }): Promise<void> {
    const now = Date.now();
    if (record.lastUsedAt && now - record.lastUsedAt.getTime() < usageTouchIntervalMs) {
      return;
    }

    await this.prisma.adminApiToken
      .update({
        where: {
          id: record.id,
        },
        data: {
          lastUsedAt: new Date(now),
        },
      })
      .catch(() => undefined);
  }
}

export type AdminApiTokenWithOwner = Prisma.AdminApiTokenGetPayload<{
  include: {
    owner: {
      select: {
        id: true;
        username: true;
        role: true;
        status: true;
      };
    };
  };
}>;

export type AdminApiTokenStatus = 'active' | 'expired' | 'revoked';

export interface AdminApiTokenSummary {
  id: string;
  name: string;
  tokenPrefix: string;
  ownerUserId: string;
  ownerUsername: string;
  ownerRole: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  status: AdminApiTokenStatus;
}

export function toAdminApiTokenSummary(record: AdminApiTokenWithOwner): AdminApiTokenSummary {
  return {
    id: record.id,
    name: record.name,
    tokenPrefix: record.tokenPrefix,
    ownerUserId: record.ownerUserId,
    ownerUsername: record.owner.username,
    ownerRole: record.owner.role,
    createdBy: record.createdById,
    createdAt: record.createdAt.toISOString(),
    expiresAt: record.expiresAt?.toISOString() ?? null,
    lastUsedAt: record.lastUsedAt?.toISOString() ?? null,
    revokedAt: record.revokedAt?.toISOString() ?? null,
    revokedBy: record.revokedById,
    status: getAdminApiTokenStatus(record),
  };
}

export function getAdminApiTokenStatus(
  record: Pick<AdminApiTokenWithOwner, 'expiresAt' | 'revokedAt'>,
  now = Date.now(),
): AdminApiTokenStatus {
  if (record.revokedAt) {
    return 'revoked';
  }
  if (record.expiresAt && record.expiresAt.getTime() <= now) {
    return 'expired';
  }
  return 'active';
}

export function hashAdminApiToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function normalizeAdminApiTokenName(value: string): string {
  return value
    .trim()
    .replace(/[\s\u3000]+/gu, ' ')
    .slice(0, 80);
}

export function isPlausibleAdminApiToken(token: string): boolean {
  return token.startsWith(ADMIN_API_TOKEN_PREFIX) && token.length >= ADMIN_API_TOKEN_MIN_LENGTH;
}
