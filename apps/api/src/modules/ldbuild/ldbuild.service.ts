import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '../../framework.js';
import type { AuthenticatedUser } from '../../shared/auth/session-auth.service.js';
import { PrismaService } from '../../shared/database/prisma.service.js';
import type { AdminLdbuildGrantsQueryDto, UpdateLdbuildGrantDto } from './ldbuild.dto.js';
import {
  LDBUILD_MAX_ACTIVE_TOKENS,
  LDBUILD_TOKEN_PREFIX,
  LDBUILD_TOKEN_TTL_DAYS,
  isLdbuildMcpEnabled,
  ldbuildTierLabels,
  type LdbuildGrantStatusValue,
  type LdbuildTierValue,
} from './ldbuild.constants.js';

const tokenPrefixLength = LDBUILD_TOKEN_PREFIX.length + 8;

export interface LdbuildGrantItem {
  userId: string;
  username: string;
  userStatus: string;
  serverAccountName: string | null;
  serverAccountVerified: boolean;
  tier: LdbuildTierValue;
  status: LdbuildGrantStatusValue;
  xuid: string | null;
  xuidVerifiedAt: string | null;
  note: string;
  createdAt: string;
  updatedAt: string;
  activeTokenCount: number;
}

export interface LdbuildTokenItem {
  id: string;
  name: string;
  tokenPrefix: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  status: 'active' | 'expired' | 'revoked';
}

export interface LdbuildSnapshotPayload {
  snapshot_id: string;
  generated_at: string;
  grants: Array<{
    user_id: string;
    username: string;
    user_status: string;
    tier: LdbuildTierValue;
    grant_status: LdbuildGrantStatusValue;
    xuid: string;
    updated_at: string;
  }>;
  tokens: Array<{
    key_id: string;
    token_hash: string;
    user_id: string;
    label: string;
    expires_at: string;
    revoked_at: null;
  }>;
}

@Injectable()
export class LdbuildService {
  constructor(private readonly prisma: PrismaService) {}

  async listGrants(query: AdminLdbuildGrantsQueryDto): Promise<{ items: LdbuildGrantItem[]; tiers: string[] }> {
    const keyword = query.keyword?.trim();
    const grants = await this.prisma.ldbuildGrant.findMany({
      where: keyword
        ? {
            user: {
              OR: [
                { username: { contains: keyword } },
                { serverAccountName: { contains: keyword } },
              ],
            },
          }
        : {},
      include: {
        user: {
          select: {
            id: true,
            username: true,
            status: true,
            serverAccountName: true,
            serverAccountVerified: true,
          },
        },
      },
      orderBy: {
        updatedAt: 'desc',
      },
      take: readTake(query.take),
    });

    const activeTokenCounts = await this.countActiveTokens(grants.map((grant) => grant.userId));
    return {
      items: grants.map((grant) => toGrantItem(grant, activeTokenCounts.get(grant.userId) ?? 0)),
      tiers: Object.keys(ldbuildTierLabels),
    };
  }

  async upsertGrant(
    actor: AuthenticatedUser,
    targetUserId: string,
    dto: UpdateLdbuildGrantDto,
  ): Promise<LdbuildGrantItem> {
    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: {
        id: true,
        username: true,
        status: true,
        role: true,
        serverAccountName: true,
        serverAccountVerified: true,
        ldbuildGrant: true,
      },
    });
    if (!user) {
      throw new NotFoundException('用户不存在。');
    }
    if (user.status === 'Deleted') {
      throw new BadRequestException('已注销用户不能配置 ldbuild 授权。');
    }
    if (user.id === actor.id) {
      throw new ForbiddenException('不能给自己配置 ldbuild 授权。');
    }
    if ((dto.tier === 'operator' || dto.tier === 'admin') && actor.role !== 'super_admin') {
      throw new ForbiddenException('只有超级管理员可以授予 operator / admin 档位。');
    }

    const existing = user.ldbuildGrant;
    const xuid = dto.xuid === undefined ? (existing?.xuid ?? null) : dto.xuid?.trim() || null;
    if (dto.tier !== 'reader') {
      if (!user.serverAccountVerified) {
        throw new BadRequestException('该用户尚未通过服务器账号验证，不能授予 builder 及以上档位。');
      }
      if (!xuid) {
        throw new BadRequestException('builder 及以上档位必须填写 XUID。');
      }
    }
    if (xuid) {
      const conflict = await this.prisma.ldbuildGrant.findUnique({ where: { xuid }, select: { userId: true } });
      if (conflict && conflict.userId !== user.id) {
        throw new ConflictException('该 XUID 已绑定到其他用户。');
      }
    }

    const status: LdbuildGrantStatusValue = dto.status ?? existing?.status ?? 'active';
    const note = dto.note === undefined ? (existing?.note ?? '') : dto.note.trim().slice(0, 200);
    const xuidVerifiedAt =
      xuid === null ? null : xuid !== (existing?.xuid ?? null) ? new Date() : (existing?.xuidVerifiedAt ?? new Date());

    const saved = await this.prisma.$transaction(async (tx) => {
      const record = existing
        ? await tx.ldbuildGrant.update({
            where: { userId: user.id },
            data: {
              tier: dto.tier,
              status,
              xuid,
              xuidVerifiedAt,
              note,
              updatedById: actor.id,
            },
          })
        : await tx.ldbuildGrant.create({
            data: {
              userId: user.id,
              tier: dto.tier,
              status,
              xuid,
              xuidVerifiedAt,
              note,
              createdById: actor.id,
              updatedById: actor.id,
            },
          });

      const eventType = !existing
        ? 'ldbuild.grant.created'
        : status === 'suspended' && existing.status !== 'suspended'
          ? 'ldbuild.grant.suspended'
          : 'ldbuild.grant.updated';
      await tx.auditLog.create({
        data: {
          eventType,
          actorType: 'admin',
          actorId: actor.id,
          subjectType: 'ldbuild_grant',
          subjectId: user.id,
          summary: {
            tier: dto.tier,
            previousTier: existing?.tier ?? null,
            status,
            previousStatus: existing?.status ?? null,
            xuidSet: Boolean(xuid),
            noteLength: note.length,
          },
        },
      });
      return record;
    });

    const counts = await this.countActiveTokens([user.id]);
    return toGrantItem(
      { ...saved, user: pickGrantUser(user) },
      counts.get(user.id) ?? 0,
    );
  }

  /** 停用授权并吊销该用户所有有效令牌；保留授权记录供审计追溯。 */
  async suspendGrant(actor: AuthenticatedUser, targetUserId: string): Promise<LdbuildGrantItem> {
    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: {
        id: true,
        username: true,
        status: true,
        serverAccountName: true,
        serverAccountVerified: true,
        ldbuildGrant: true,
      },
    });
    if (!user) {
      throw new NotFoundException('用户不存在。');
    }
    if (user.id === actor.id) {
      throw new ForbiddenException('不能停用自己的 ldbuild 授权。');
    }
    if (!user.ldbuildGrant) {
      throw new NotFoundException('该用户没有 ldbuild 授权。');
    }

    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const record = await tx.ldbuildGrant.update({
        where: { userId: user.id },
        data: { status: 'suspended', updatedById: actor.id },
      });
      const revoked = await tx.ldbuildToken.updateMany({
        where: { ownerUserId: user.id, revokedAt: null },
        data: { revokedAt: now, revokedById: actor.id },
      });
      await tx.auditLog.create({
        data: {
          eventType: 'ldbuild.grant.suspended',
          actorType: 'admin',
          actorId: actor.id,
          subjectType: 'ldbuild_grant',
          subjectId: user.id,
          summary: { tier: record.tier, revokedTokens: revoked.count },
        },
      });
      return record;
    });

    const counts = await this.countActiveTokens([user.id]);
    return toGrantItem({ ...saved, user: pickGrantUser(user) }, counts.get(user.id) ?? 0);
  }

  async getAccountOverview(user: AuthenticatedUser) {
    const grant = await this.prisma.ldbuildGrant.findUnique({ where: { userId: user.id } });
    const tokens = await this.prisma.ldbuildToken.findMany({
      where: { ownerUserId: user.id },
      orderBy: { createdAt: 'desc' },
    });
    const activeTokenCount = tokens.filter((token) => getTokenStatus(token) === 'active').length;

    return {
      viewer: {
        userId: user.id,
        username: user.username,
        status: user.status,
        serverAccountName: user.serverAccountName,
        serverAccountVerified: user.serverAccountVerified,
      },
      grant: grant
        ? {
            tier: grant.tier,
            status: grant.status,
            xuid: grant.xuid,
            note: grant.note,
            updatedAt: grant.updatedAt.toISOString(),
          }
        : null,
      tokens: tokens.map(toTokenItem),
      canCreateToken:
        isLdbuildMcpEnabled() &&
        user.status === 'Active' &&
        grant?.status === 'active' &&
        activeTokenCount < LDBUILD_MAX_ACTIVE_TOKENS,
      maxActiveTokens: LDBUILD_MAX_ACTIVE_TOKENS,
      tokenTtlDays: LDBUILD_TOKEN_TTL_DAYS,
    };
  }

  /** 签发令牌：明文只在本方法的返回值中出现一次，数据库只落 SHA-256。 */
  async createToken(user: AuthenticatedUser, name: string): Promise<{ item: LdbuildTokenItem; token: string }> {
    if (!isLdbuildMcpEnabled()) {
      throw new ServiceUnavailableException('ldbuild MCP 接入未启用。');
    }
    const grant = await this.prisma.ldbuildGrant.findUnique({ where: { userId: user.id } });
    if (!grant || grant.status !== 'active') {
      throw new ForbiddenException('尚未开通 ldbuild 授权，请联系管理员。');
    }
    if (user.status !== 'Active') {
      throw new ForbiddenException('账户未激活，不能签发 ldbuild 令牌。');
    }

    const activeTokenCount = await this.prisma.ldbuildToken.count({
      where: { ownerUserId: user.id, revokedAt: null, expiresAt: { gt: new Date() } },
    });
    if (activeTokenCount >= LDBUILD_MAX_ACTIVE_TOKENS) {
      throw new BadRequestException(
        `每个用户最多保留 ${LDBUILD_MAX_ACTIVE_TOKENS} 枚有效令牌，请先吊销旧令牌。`,
      );
    }

    const keyId = await this.allocateKeyId();
    const secret = randomBytes(32).toString('base64url');
    const token = `${LDBUILD_TOKEN_PREFIX}${keyId}_${secret}`;
    const expiresAt = new Date(Date.now() + LDBUILD_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
    const normalizedName = normalizeTokenName(name);

    const record = await this.prisma.$transaction(async (tx) => {
      const created = await tx.ldbuildToken.create({
        data: {
          keyId,
          tokenPrefix: `${token.slice(0, tokenPrefixLength)}…`,
          tokenHash: createHash('sha256').update(token, 'utf8').digest('hex'),
          ownerUserId: user.id,
          name: normalizedName,
          expiresAt,
        },
      });
      await tx.auditLog.create({
        data: {
          eventType: 'ldbuild.token.created',
          actorType: 'user',
          actorId: user.id,
          subjectType: 'ldbuild_token',
          subjectId: created.id,
          summary: {
            keyId,
            name: normalizedName,
            tier: grant.tier,
            expiresAt: expiresAt.toISOString(),
          },
        },
      });
      return created;
    });

    return { item: toTokenItem(record), token };
  }

  async revokeToken(user: AuthenticatedUser, tokenId: string): Promise<LdbuildTokenItem> {
    const existing = await this.prisma.ldbuildToken.findUnique({ where: { id: tokenId } });
    if (!existing || existing.ownerUserId !== user.id) {
      throw new NotFoundException('令牌不存在。');
    }
    if (existing.revokedAt) {
      return toTokenItem(existing);
    }

    const now = new Date();
    const record = await this.prisma.$transaction(async (tx) => {
      const revoked = await tx.ldbuildToken.update({
        where: { id: tokenId },
        data: { revokedAt: now, revokedById: user.id },
      });
      await tx.auditLog.create({
        data: {
          eventType: 'ldbuild.token.revoked',
          actorType: 'user',
          actorId: user.id,
          subjectType: 'ldbuild_token',
          subjectId: tokenId,
          summary: { keyId: existing.keyId, name: existing.name },
        },
      });
      return revoked;
    });

    return toTokenItem(record);
  }

  /**
   * 全量快照：只输出网关校验所需字段，不含邮箱、密码哈希或令牌明文。
   * 已吊销令牌不再下发，网关会删除对应镜像行，从而在下一轮同步后失效。
   */
  async buildSnapshot(): Promise<LdbuildSnapshotPayload> {
    const grants = await this.prisma.ldbuildGrant.findMany({
      include: {
        user: {
          select: { id: true, username: true, status: true },
        },
      },
      orderBy: { userId: 'asc' },
    });
    const tokens = await this.prisma.ldbuildToken.findMany({
      where: {
        revokedAt: null,
        owner: { ldbuildGrant: { isNot: null } },
      },
      orderBy: { keyId: 'asc' },
    });

    const snapshotGrants = grants.map((grant) => ({
      user_id: grant.user.id,
      username: grant.user.username,
      user_status: grant.user.status,
      tier: grant.tier as LdbuildTierValue,
      grant_status: grant.status as LdbuildGrantStatusValue,
      xuid: grant.xuid ?? '',
      updated_at: grant.updatedAt.toISOString(),
    }));
    const snapshotTokens = tokens.map((token) => ({
      key_id: token.keyId,
      token_hash: token.tokenHash,
      user_id: token.ownerUserId,
      label: token.name,
      expires_at: token.expiresAt.toISOString(),
      revoked_at: null,
    }));

    const snapshotId = createHash('sha256')
      .update(JSON.stringify({ grants: snapshotGrants, tokens: snapshotTokens }), 'utf8')
      .digest('hex');

    return {
      snapshot_id: `sha256:${snapshotId}`,
      generated_at: new Date().toISOString(),
      grants: snapshotGrants,
      tokens: snapshotTokens,
    };
  }

  private async countActiveTokens(userIds: string[]): Promise<Map<string, number>> {
    if (userIds.length === 0) {
      return new Map();
    }
    const rows = await this.prisma.ldbuildToken.groupBy({
      by: ['ownerUserId'],
      where: {
        ownerUserId: { in: userIds },
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      _count: { _all: true },
    });
    return new Map(rows.map((row) => [row.ownerUserId, row._count._all]));
  }

  private async allocateKeyId(): Promise<string> {
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const keyId = randomBytes(4).toString('hex');
      const existing = await this.prisma.ldbuildToken.findUnique({ where: { keyId }, select: { id: true } });
      if (!existing) {
        return keyId;
      }
    }
    throw new ConflictException('无法生成唯一令牌标识，请重试。');
  }
}

type GrantRecord = {
  userId: string;
  tier: string;
  status: string;
  xuid: string | null;
  xuidVerifiedAt: Date | null;
  note: string;
  createdAt: Date;
  updatedAt: Date;
  user: {
    id: string;
    username: string;
    status: string;
    serverAccountName: string | null;
    serverAccountVerified: boolean;
  };
};

function pickGrantUser(user: {
  id: string;
  username: string;
  status: string;
  serverAccountName: string | null;
  serverAccountVerified: boolean;
}) {
  return {
    id: user.id,
    username: user.username,
    status: user.status,
    serverAccountName: user.serverAccountName,
    serverAccountVerified: user.serverAccountVerified,
  };
}

function toGrantItem(record: GrantRecord, activeTokenCount: number): LdbuildGrantItem {
  return {
    userId: record.user.id,
    username: record.user.username,
    userStatus: record.user.status,
    serverAccountName: record.user.serverAccountName,
    serverAccountVerified: record.user.serverAccountVerified,
    tier: record.tier as LdbuildTierValue,
    status: record.status as LdbuildGrantStatusValue,
    xuid: record.xuid,
    xuidVerifiedAt: record.xuidVerifiedAt?.toISOString() ?? null,
    note: record.note,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    activeTokenCount,
  };
}

function toTokenItem(record: {
  id: string;
  name: string;
  tokenPrefix: string;
  createdAt: Date;
  expiresAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}): LdbuildTokenItem {
  return {
    id: record.id,
    name: record.name,
    tokenPrefix: record.tokenPrefix,
    createdAt: record.createdAt.toISOString(),
    expiresAt: record.expiresAt.toISOString(),
    lastUsedAt: record.lastUsedAt?.toISOString() ?? null,
    revokedAt: record.revokedAt?.toISOString() ?? null,
    status: getTokenStatus(record),
  };
}

function getTokenStatus(record: {
  expiresAt: Date;
  revokedAt: Date | null;
}): 'active' | 'expired' | 'revoked' {
  if (record.revokedAt) {
    return 'revoked';
  }
  if (record.expiresAt.getTime() <= Date.now()) {
    return 'expired';
  }
  return 'active';
}

function normalizeTokenName(value: string): string {
  return value.trim().replace(/[\s\u3000]+/gu, ' ').slice(0, 80);
}

function readTake(value: string | undefined): number {
  const parsed = Number.parseInt(value ?? '100', 10);
  if (!Number.isFinite(parsed)) {
    return 100;
  }
  return Math.min(Math.max(parsed, 1), 200);
}
