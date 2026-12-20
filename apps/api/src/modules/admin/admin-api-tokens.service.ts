import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '../../framework.js';
import type { EventBus } from '@ldpass/event-bus';
import { EVENT_BUS } from '@ldpass/event-bus';
import type { AuthenticatedUser } from '../../shared/auth/session-auth.service.js';
import {
  AdminApiTokenService,
  ADMIN_API_TOKEN_EXPIRES_IN_DAYS_MAX,
  normalizeAdminApiTokenName,
  toAdminApiTokenSummary,
} from '../../shared/auth/admin-api-token.service.js';
import { PrismaService } from '../../shared/database/prisma.service.js';
import type { AdminApiTokensQueryDto, CreateAdminApiTokenDto } from './dto.js';

const GLOBAL_ADMIN_USER_ID = 'remote-admin-api';

@Injectable()
export class AdminApiTokensService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly adminApiTokens: AdminApiTokenService,
    @Inject(EVENT_BUS) private readonly eventBus: EventBus,
  ) {}

  async listTokens(admin: AuthenticatedUser, query: AdminApiTokensQueryDto) {
    const canManageOthers = admin.role === 'super_admin';
    const wantsAll = query.scope === 'all';
    const requestedOwner = query.owner?.trim();

    if (!canManageOthers) {
      if (wantsAll || (requestedOwner && requestedOwner !== admin.id)) {
        throw new ForbiddenException('只有超级管理员可以查看其他管理员的 Token。');
      }
    }

    const ownerUserId = wantsAll ? undefined : requestedOwner || admin.id;
    const records = await this.adminApiTokens.listTokens(ownerUserId);
    const items = records.map((record) => toAdminApiTokenSummary(record));
    const owners = canManageOthers
      ? await this.prisma.user.findMany({
          where: {
            status: 'Active',
            role: {
              in: ['admin', 'super_admin'],
            },
          },
          select: {
            id: true,
            username: true,
            role: true,
          },
          orderBy: {
            username: 'asc',
          },
        })
      : [];

    return {
      items,
      viewer: {
        userId: admin.id,
        username: admin.username,
        email: admin.email,
        role: admin.role,
        serverAccountName: admin.serverAccountName,
        serverAccountVerified: admin.serverAccountVerified,
      },
      canManageOthers,
      scope: wantsAll ? ('all' as const) : ('self' as const),
      owners,
    };
  }

  async createToken(admin: AuthenticatedUser, dto: CreateAdminApiTokenDto) {
    const requestedOwner = dto.ownerUserId?.trim();
    const creatingForSelf = !requestedOwner || requestedOwner === admin.id;

    if (creatingForSelf && admin.id === GLOBAL_ADMIN_USER_ID) {
      throw new BadRequestException(
        '全局引导 Token 不是真实管理员，请指定 ownerUserId 为实际管理员创建个人 Token。',
      );
    }

    if (!creatingForSelf && admin.role !== 'super_admin') {
      throw new ForbiddenException('只有超级管理员可以替其他管理员创建 Token。');
    }

    const owner = await this.readTokenOwner(
      creatingForSelf ? admin.id : requestedOwner,
      creatingForSelf,
    );
    const name = normalizeAdminApiTokenName(dto.name);
    if (!name) {
      throw new BadRequestException('Token 名称不能为空。');
    }
    const expiresInDays = dto.expiresInDays ?? 0;

    if (expiresInDays < 0 || expiresInDays > ADMIN_API_TOKEN_EXPIRES_IN_DAYS_MAX) {
      throw new BadRequestException(
        `Token 有效期需要是 0 到 ${ADMIN_API_TOKEN_EXPIRES_IN_DAYS_MAX} 天。`,
      );
    }

    const { record, token } = await this.adminApiTokens.createToken({
      name,
      ownerUserId: owner.id,
      createdById: admin.id,
      expiresInDays,
    });

    await this.eventBus.publish({
      type: 'AdminApiTokenCreated',
      eventId: randomUUID(),
      occurredAt: record.createdAt.toISOString(),
      actorType: 'admin',
      actorId: admin.id,
      payload: {
        adminApiTokenId: record.id,
        name: record.name,
        ownerUserId: record.ownerUserId,
        ownerUsername: record.owner.username,
        createdBy: admin.id,
        ...(record.expiresAt ? { expiresAt: record.expiresAt.toISOString() } : {}),
      },
    });

    return {
      item: toAdminApiTokenSummary(record),
      token,
    };
  }

  async revokeToken(admin: AuthenticatedUser, tokenId: string) {
    const existing = await this.adminApiTokens.findTokenById(tokenId);
    if (!existing) {
      throw new NotFoundException('Token 不存在。');
    }

    if (existing.ownerUserId !== admin.id && admin.role !== 'super_admin') {
      throw new ForbiddenException(
        '只能撤销自己生成的 Token；其他管理员的 Token 需要超级管理员操作。',
      );
    }

    const revoked = await this.adminApiTokens.revokeToken(tokenId, admin.id);
    if (!revoked) {
      throw new NotFoundException('Token 不存在。');
    }

    if (!existing.revokedAt) {
      await this.eventBus.publish({
        type: 'AdminApiTokenRevoked',
        eventId: randomUUID(),
        occurredAt: (revoked.revokedAt ?? new Date()).toISOString(),
        actorType: 'admin',
        actorId: admin.id,
        payload: {
          adminApiTokenId: revoked.id,
          ownerUserId: revoked.ownerUserId,
          revokedBy: admin.id,
        },
      });
    }

    return {
      item: toAdminApiTokenSummary(revoked),
    };
  }

  private async readTokenOwner(userId: string | undefined, self: boolean): Promise<{ id: string }> {
    if (!userId) {
      throw new BadRequestException('缺少 Token 所有者。');
    }

    const user = await this.prisma.user.findUnique({
      where: {
        id: userId,
      },
      select: {
        id: true,
        role: true,
        status: true,
      },
    });

    if (!user) {
      throw new NotFoundException(self ? '当前管理员账户不存在。' : '目标管理员不存在。');
    }

    if (user.status !== 'Active' || (user.role !== 'admin' && user.role !== 'super_admin')) {
      throw new BadRequestException(
        self
          ? '当前账户不是有效管理员，不能创建 Token。'
          : '目标账户当前不是有效管理员，请先授予管理员权限。',
      );
    }

    return user;
  }
}
