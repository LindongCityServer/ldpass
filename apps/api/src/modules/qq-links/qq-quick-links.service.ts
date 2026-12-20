import { randomBytes, randomUUID } from 'node:crypto';
import type { YctQqLinkFailureReason } from '@ldpass/contracts';
import type { Prisma } from '@ldpass/database';
import { EVENT_BUS, type EventBus } from '@ldpass/event-bus';
import { Inject, Injectable, ServiceUnavailableException } from '../../framework.js';
import { readSecretValue } from '../../shared/auth/secret-config.js';
import { PrismaService } from '../../shared/database/prisma.service.js';
import { isQqConnectConfigured } from '../qq-connect/qq-connect.config.js';
import {
  createQqLinkToken,
  hashQqLinkToken,
  hashQqOpenId,
  maskQqOpenId,
  normalizeQqLinkToken,
  normalizeQqOpenId,
  safeEqualText,
} from './qq-link-crypto.js';
import { throwQqLinkError } from './qq-link-errors.js';
import {
  isQqLinkTokenConfirmAllowed,
  isQqLinkTokenIssueAllowed,
  recordQqLinkTokenConfirmFailure,
  recordQqLinkTokenIssue,
} from './qq-link-throttle.js';
import type { ConfirmQqQuickLinkDto, PrepareQqQuickLinkDto } from './qq-quick-links.dto.js';

const ttlMs = 5 * 60 * 1000;

function readEvent(dto: PrepareQqQuickLinkDto) {
  const connectAppId = readSecretValue('QQ_BOT_VERIFIED_CONNECT_APP_ID');
  if (
    !isQqConnectConfigured() ||
    !connectAppId ||
    connectAppId !== readSecretValue('QQ_CONNECT_APP_ID')
  ) {
    throw new ServiceUnavailableException('QQ 快捷绑定未配置或未启用。');
  }
  const qqOpenId = normalizeQqOpenId(dto.openId);
  const unionOpenId = normalizeQqOpenId(dto.unionOpenId);
  const qqScope = dto.scope;
  const groupOpenId = normalizeQqOpenId(dto.groupOpenId ?? '');
  if (
    dto.connectAppId !== connectAppId ||
    !qqOpenId ||
    !unionOpenId ||
    (qqScope !== 'c2c' && qqScope !== 'group') ||
    (qqScope === 'group' ? !groupOpenId : dto.groupOpenId?.trim())
  ) {
    throwQqLinkError('invalid_request', 'QQ 快捷绑定应用或身份参数不正确。');
  }
  return {
    connectAppId,
    unionOpenId,
    identity: { qqOpenId, qqScope, groupOpenId },
    throttleKey: `quick:${qqScope}:${groupOpenId ?? ''}:${qqOpenId}`,
  };
}

type QuickEvent = ReturnType<typeof readEvent>;

function auditEvent() {
  return {
    eventId: randomUUID(),
    occurredAt: new Date().toISOString(),
    actorType: 'system' as const,
    actorId: 'qq_bot',
  };
}

function auditIdentity({ qqScope, qqOpenId, groupOpenId }: QuickEvent['identity']) {
  return {
    scope: qqScope,
    openIdHash: hashQqOpenId(qqOpenId),
    openIdMasked: maskQqOpenId(qqOpenId),
    ...(groupOpenId
      ? {
          groupOpenIdHash: hashQqOpenId(groupOpenId),
          groupOpenIdMasked: maskQqOpenId(groupOpenId),
        }
      : {}),
  };
}

class QuickLinkFailure extends Error {
  constructor(
    readonly reason: YctQqLinkFailureReason,
    readonly tokenId?: string,
  ) {
    super(reason);
  }
}

@Injectable()
export class QqQuickLinksService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(EVENT_BUS) private readonly eventBus: EventBus,
  ) {}

  async prepare(dto: PrepareQqQuickLinkDto) {
    const { identity, connectAppId, unionOpenId, throttleKey } = readEvent(dto);
    if (!isQqLinkTokenIssueAllowed(throttleKey)) {
      throwQqLinkError('rate_limited', '发起快捷绑定过于频繁，请稍后再试。');
    }
    recordQqLinkTokenIssue(throttleKey);

    const issued = await this.transaction(async (tx) => {
      // 机器人事件的 unionOpenId 对应已核验网站应用的 openId，不能使用 unionId 回退。
      const binding = await tx.qqConnectBinding.findUnique({
        where: { openId: unionOpenId },
        select: { id: true, userId: true, openId: true, user: { select: { status: true } } },
      });
      if (!binding || binding.openId !== unionOpenId || binding.user.status !== 'Active') {
        return null;
      }
      await tx.qqBotQuickLinkRequest.updateMany({
        where: { ...identity, status: 'active' },
        data: { status: 'revoked' },
      });
      const token = createQqLinkToken();
      const expiresAt = new Date(Date.now() + ttlMs);
      const record = await tx.qqBotQuickLinkRequest.create({
        data: {
          ...identity,
          connectAppId,
          connectBindingId: binding.id,
          userId: binding.userId,
          tokenHash: hashQqLinkToken(token),
          expiresAt,
        },
        select: { id: true },
      });
      return { tokenId: record.id, token, expiresAt: expiresAt.toISOString() };
    }).catch((error: unknown) => {
      if (error instanceof QuickLinkFailure) {
        throwQqLinkError(error.reason, '快捷绑定请求冲突，请稍后重试。');
      }
      throw error;
    });
    if (!issued) return { ok: true, matched: false } as const;
    const { tokenId, token, expiresAt } = issued;
    await this.eventBus.publish({
      ...auditEvent(),
      type: 'QqLinkTokenIssued',
      payload: { tokenId, expiresAt, ...auditIdentity(identity) },
    });
    return { ok: true, matched: true, token, expiresAt } as const;
  }

  async confirm(dto: ConfirmQqQuickLinkDto) {
    const event = readEvent(dto);
    const { identity, throttleKey } = event;
    try {
      if (!isQqLinkTokenConfirmAllowed(throttleKey)) throw new QuickLinkFailure('rate_limited');
      const token = normalizeQqLinkToken(dto.token);
      if (!token) throw new QuickLinkFailure('token_invalid');
      const tokenHash = hashQqLinkToken(token);
      const { link, created, tokenId } = await this.transaction((tx) =>
        this.consume(tx, event, tokenHash),
      );
      await this.eventBus.publish({
        ...auditEvent(),
        type: 'QqLinkTokenConsumeSucceeded',
        payload: {
          ...auditIdentity(identity),
          tokenId,
          qqLinkId: link.id,
          userId: link.ldpassUserId,
          created,
        },
      });
      return { ok: true, link } as const;
    } catch (error) {
      if (!(error instanceof QuickLinkFailure)) throw error;
      if (error.reason !== 'rate_limited') recordQqLinkTokenConfirmFailure(throttleKey);
      await this.eventBus.publish({
        ...auditEvent(),
        type: 'QqLinkTokenConsumeFailed',
        payload: {
          ...auditIdentity(identity),
          reason: error.reason,
          ...(error.tokenId ? { tokenId: error.tokenId } : {}),
        },
      });
      throwQqLinkError(error.reason, '快捷绑定确认失败，请稍后重新发起绑定。');
    }
  }

  private async consume(tx: Prisma.TransactionClient, event: QuickEvent, tokenHash: string) {
    const { identity, connectAppId, unionOpenId } = event;
    const { qqOpenId, qqScope, groupOpenId } = identity;
    const record = await tx.qqBotQuickLinkRequest.findUnique({ where: { tokenHash } });
    if (!record || !safeEqualText(record.tokenHash, tokenHash)) {
      throw new QuickLinkFailure('token_invalid');
    }
    const { id, userId, connectBindingId } = record;
    if (record.connectAppId !== connectAppId) throw new QuickLinkFailure('token_invalid', id);
    if (record.qqOpenId !== qqOpenId) throw new QuickLinkFailure('openid_mismatch', id);
    if (record.qqScope !== qqScope || record.groupOpenId !== groupOpenId) {
      throw new QuickLinkFailure('group_mismatch', id);
    }
    if (record.status === 'used') throw new QuickLinkFailure('token_used', id);
    if (record.status === 'expired') throw new QuickLinkFailure('token_expired', id);
    if (record.status !== 'active') throw new QuickLinkFailure('token_invalid', id);
    if (record.expiresAt <= new Date()) throw new QuickLinkFailure('token_expired', id);

    const binding = await tx.qqConnectBinding.findUnique({
      where: { openId: unionOpenId },
      select: {
        id: true,
        openId: true,
        userId: true,
        user: { select: { username: true, status: true } },
      },
    });
    if (
      !binding ||
      binding.id !== connectBindingId ||
      binding.userId !== userId ||
      binding.openId !== unionOpenId
    ) {
      throw new QuickLinkFailure('openid_mismatch', id);
    }
    if (binding.user.status !== 'Active') throw new QuickLinkFailure('account_inactive', id);

    const conflict = await tx.yctQqLink.findFirst({
      where: { qqOpenId, status: 'active', ldpassUserId: { not: userId } },
      select: { id: true },
    });
    if (conflict) throw new QuickLinkFailure('openid_already_linked', id);
    const activeKey = qqScope === 'group' ? `group:${groupOpenId}:${qqOpenId}` : `c2c:${qqOpenId}`;
    const existing = await tx.yctQqLink.findUnique({ where: { activeKey } });
    if (
      existing &&
      (existing.status !== 'active' ||
        existing.ldpassUserId !== userId ||
        existing.qqScope !== qqScope ||
        existing.qqOpenId !== qqOpenId ||
        existing.groupOpenId !== groupOpenId)
    ) {
      throw new QuickLinkFailure('link_conflict', id);
    }
    const now = new Date();
    const consumed = await tx.qqBotQuickLinkRequest.updateMany({
      where: {
        id,
        tokenHash,
        ...identity,
        connectAppId,
        connectBindingId,
        userId,
        status: 'active',
        expiresAt: { gt: now },
      },
      data: { status: 'used', usedAt: now },
    });
    if (consumed.count !== 1) {
      throw new QuickLinkFailure(record.expiresAt <= now ? 'token_expired' : 'link_conflict', id);
    }
    const link = existing
      ? await tx.yctQqLink.update({ where: { id: existing.id }, data: { lastSeenAt: now } })
      : await tx.yctQqLink.create({
          data: {
            id: `qq_link_${randomBytes(12).toString('hex')}`,
            ...identity,
            ldpassUserId: userId,
            activeKey,
            status: 'active',
            lastSeenAt: now,
          },
        });
    return {
      tokenId: id,
      created: !existing,
      link: {
        id: link.id,
        ldpassUserId: userId,
        username: binding.user.username,
        scope: qqScope,
        groupOpenId,
        createdAt: link.createdAt.toISOString(),
      },
    };
  }

  private async transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.prisma.$transaction(work, { isolationLevel: 'Serializable' });
      } catch (error) {
        if (!error || typeof error !== 'object' || !('code' in error)) throw error;
        if (error.code === 'P2034' && attempt < 3) continue;
        if (error.code === 'P2034' || error.code === 'P2002') {
          throw new QuickLinkFailure('link_conflict');
        }
        throw error;
      }
    }
  }
}
