import { Inject, Injectable, NotFoundException } from '../../framework.js';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@ldpass/database';
import type { EventBus } from '@ldpass/event-bus';
import { EVENT_BUS } from '@ldpass/event-bus';
import type { AuthenticatedUser } from '../../shared/auth/session-auth.service.js';
import { PrismaService } from '../../shared/database/prisma.service.js';
import { maskQqOpenId } from '../qq-links/qq-link-crypto.js';
import type { AdminQqBindingsQueryDto } from './dto.js';

export interface AdminBotQqBinding {
  id: string;
  userId: string;
  username: string;
  scope: 'c2c' | 'group';
  status: 'active' | 'revoked';
  openIdMasked: string;
  groupOpenIdMasked: string | null;
  serverAccountName: string | null;
  serverAccountVerified: boolean;
  createdAt: string;
  lastSeenAt: string | null;
}

export interface AdminQqLoginBinding {
  id: string;
  userId: string;
  username: string;
  nickname: string | null;
  openIdMasked: string;
  unionIdMasked: string | null;
  createdAt: string;
  lastLoginAt: string | null;
}

/**
 * 管理后台的 QQ 绑定兜底：查看机器人单聊/群聊绑定和 QQ 登录绑定，并可解除。
 * 列表只返回打码后的 openid，避免后台页面或导出带出完整外部身份。
 */
@Injectable()
export class AdminQqBindingsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(EVENT_BUS) private readonly eventBus: EventBus,
  ) {}

  async list(query: AdminQqBindingsQueryDto): Promise<{
    botLinks: AdminBotQqBinding[];
    loginBindings: AdminQqLoginBinding[];
    counts: { botActive: number; botGroupActive: number; login: number };
  }> {
    const keyword = query.keyword?.trim();
    const status = query.status === 'all' ? undefined : (query.status ?? 'active');
    const scope = query.scope;

    const botWhere: Prisma.YctQqLinkWhereInput = {
      ...(status ? { status } : {}),
      ...(scope ? { qqScope: scope } : {}),
      ...(keyword
        ? {
            OR: [
              { qqOpenId: { contains: keyword } },
              { groupOpenId: { contains: keyword } },
              { user: { username: { contains: keyword } } },
            ],
          }
        : {}),
    };
    const loginWhere: Prisma.QqConnectBindingWhereInput = keyword
      ? {
          OR: [
            { openId: { contains: keyword } },
            { nickname: { contains: keyword } },
            { user: { username: { contains: keyword } } },
          ],
        }
      : {};

    const [botLinks, loginBindings, botActive, botGroupActive, login] = await Promise.all([
      this.prisma.yctQqLink.findMany({
        where: botWhere,
        orderBy: { createdAt: 'desc' },
        take: 300,
        include: {
          user: {
            select: {
              username: true,
              serverAccountName: true,
              serverAccountVerified: true,
            },
          },
        },
      }),
      this.prisma.qqConnectBinding.findMany({
        where: loginWhere,
        orderBy: { createdAt: 'desc' },
        take: 200,
        include: {
          user: {
            select: {
              username: true,
            },
          },
        },
      }),
      this.prisma.yctQqLink.count({ where: { status: 'active' } }),
      this.prisma.yctQqLink.count({ where: { status: 'active', qqScope: 'group' } }),
      this.prisma.qqConnectBinding.count(),
    ]);

    return {
      botLinks: botLinks.map((link) => ({
        id: link.id,
        userId: link.ldpassUserId,
        username: link.user.username,
        scope: link.qqScope,
        status: link.status,
        openIdMasked: maskQqOpenId(link.qqOpenId),
        groupOpenIdMasked: link.groupOpenId ? maskQqOpenId(link.groupOpenId) : null,
        serverAccountName: link.user.serverAccountName,
        serverAccountVerified: link.user.serverAccountVerified,
        createdAt: link.createdAt.toISOString(),
        lastSeenAt: link.lastSeenAt?.toISOString() ?? null,
      })),
      loginBindings: loginBindings.map((binding) => ({
        id: binding.id,
        userId: binding.userId,
        username: binding.user.username,
        nickname: binding.nickname,
        openIdMasked: maskQqOpenId(binding.openId),
        unionIdMasked: binding.unionId ? maskQqOpenId(binding.unionId) : null,
        createdAt: binding.createdAt.toISOString(),
        lastLoginAt: binding.lastLoginAt?.toISOString() ?? null,
      })),
      counts: { botActive, botGroupActive, login },
    };
  }

  async revokeBotLink(linkId: string, admin: AuthenticatedUser): Promise<{ ok: true }> {
    const link = await this.prisma.yctQqLink.findUnique({
      where: { id: linkId },
    });
    if (!link) {
      throw new NotFoundException('QQ 绑定不存在或已被删除。');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.qqBotQuickLinkRequest.updateMany({
        where: {
          qqOpenId: link.qqOpenId,
          qqScope: link.qqScope,
          groupOpenId: link.groupOpenId,
          status: 'active',
        },
        data: { status: 'revoked' },
      });
      if (link.status === 'active') {
        await tx.yctQqLink.updateMany({
          where: { id: link.id, status: 'active' },
          data: { status: 'revoked', activeKey: null },
        });
      }
    });
    if (link.status === 'active') {
      await this.eventBus.publish({
        type: 'QqLinkRevoked',
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        actorType: 'admin',
        actorId: admin.id,
        payload: {
          qqLinkId: link.id,
          userId: link.ldpassUserId,
          scope: link.qqScope,
          revokedBy: 'admin',
          ...(link.groupOpenId ? { groupOpenIdMasked: maskQqOpenId(link.groupOpenId) } : {}),
        },
      });
    }

    return { ok: true };
  }

  async revokeLoginBinding(bindingId: string, admin: AuthenticatedUser): Promise<{ ok: true }> {
    const binding = await this.prisma.qqConnectBinding.findUnique({
      where: { id: bindingId },
    });
    if (!binding) {
      throw new NotFoundException('QQ 登录绑定不存在或已被删除。');
    }

    await this.prisma.qqConnectBinding.delete({ where: { id: binding.id } });
    await this.eventBus.publish({
      type: 'QqConnectBindingRevoked',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      actorType: 'admin',
      actorId: admin.id,
      payload: {
        bindingId: binding.id,
        userId: binding.userId,
        revokedBy: 'admin',
        openIdMasked: maskQqOpenId(binding.openId),
      },
    });

    return { ok: true };
  }
}
