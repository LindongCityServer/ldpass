import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '../../framework.js';
import type { DomainEvent, DomainEventType } from '@ldpass/contracts';
import type { EventBus } from '@ldpass/event-bus';
import { EVENT_BUS } from '@ldpass/event-bus';
import { PrismaService } from '../../shared/database/prisma.service.js';
import {
  flushAdminActivityNotifications,
  notifyAdminActivity,
} from '../../shared/notifications/admin-activity-queue.js';
import type {
  AdminActivityCategory,
  AdminActivityNotificationPayload,
} from '../../shared/notifications/admin-activity-notifier.js';

/**
 * 只订阅“新进入待审核 / 待处理队列”的事件，不推送审核通过、驳回、发布、
 * 管理员处置和普通业务流水，避免把管理员私聊变成高频消息流。
 */
const adminActivityEventTypes: DomainEventType[] = [
  'UserRegistrationSubmitted',
  'UserAvatarChangeSubmitted',
  'ProviderSubmitted',
  'ProviderProfileChangeSubmitted',
  'ProviderApiKeyChangeSubmitted',
  'ProviderWebhookChangeSubmitted',
  'PassTemplateCreated',
  'PassTemplateUpdateSubmitted',
  'PassTicketUpdateSubmitted',
  'DisputeStatusChanged',
  'StorageAlertRaised',
];

@Injectable()
export class AdminActivityNotifierService implements OnModuleInit, OnModuleDestroy {
  private readonly unsubscribeCallbacks: Array<() => void> = [];
  private flushTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(EVENT_BUS) private readonly eventBus: EventBus,
  ) {}

  onModuleInit(): void {
    for (const eventType of adminActivityEventTypes) {
      const unsubscribe = this.eventBus.subscribe(eventType, (event) => {
        // 提醒是旁路副作用：业务事件发布不等待 relay，也不受提醒失败影响。
        void this.notifyEvent(event).catch((error: unknown) => {
          console.warn(
            `[admin-activity] 处理后台动态提醒失败：${event.eventId}（${
              error instanceof Error ? error.message : '未知错误'
            }）`,
          );
        });
      });
      this.unsubscribeCallbacks.push(unsubscribe);
    }

    const intervalSeconds = readFlushIntervalSeconds();
    this.flushTimer = setInterval(() => {
      void flushAdminActivityNotifications().catch((error: unknown) => {
        console.warn(
          `[admin-activity] 定时补发队列失败（${error instanceof Error ? error.message : '未知错误'}）`,
        );
      });
    }, intervalSeconds * 1000);
  }

  onModuleDestroy(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    for (const unsubscribe of this.unsubscribeCallbacks.splice(0)) {
      unsubscribe();
    }
  }

  private async notifyEvent(event: DomainEvent): Promise<void> {
    const payload = await this.buildNotification(event);
    if (!payload) {
      return;
    }
    await notifyAdminActivity(payload);
  }

  private async buildNotification(
    event: DomainEvent,
  ): Promise<AdminActivityNotificationPayload | null> {
    switch (event.type) {
      case 'UserRegistrationSubmitted': {
        const payload = event.payload;
        const title = payload.resubmitted
          ? '用户重新提交注册资料'
          : payload.reviewMode === 'server_account_verification'
            ? '新用户服务器验证注册'
            : '新用户注册待审核';
        return createPayload(event, 'user', title, `${payload.username} · ${payload.email}`);
      }

      case 'UserAvatarChangeSubmitted': {
        const username = await this.readUsername(event.payload.userId);
        return createPayload(
          event,
          'user',
          '用户头像待审核',
          username ? `用户：${username}` : `用户 ID：${event.payload.userId}`,
        );
      }

      case 'ProviderSubmitted': {
        if (event.payload.source === 'admin_created') {
          return null;
        }
        const provider = await this.readProvider(event.payload.providerId);
        return createPayload(
          event,
          'provider',
          event.payload.resubmitted ? '发卡方重新提交入驻申请' : '新发卡方入驻申请',
          provider
            ? `发卡方：${provider.name}${provider.slug ? `（${provider.slug}）` : ''}`
            : `发卡方 ID：${event.payload.providerId}`,
        );
      }

      case 'ProviderProfileChangeSubmitted': {
        const provider = await this.readProvider(event.payload.providerId);
        return createPayload(
          event,
          'provider',
          '发卡方资料变更待审核',
          provider ? `发卡方：${provider.name}` : `发卡方 ID：${event.payload.providerId}`,
        );
      }

      case 'ProviderApiKeyChangeSubmitted': {
        const provider = await this.readProvider(event.payload.providerId);
        const kindLabel = readApiKeyChangeKindLabel(event.payload.kind);
        return createPayload(
          event,
          'provider',
          `发卡方 API 密钥${kindLabel}申请待审核`,
          provider ? `发卡方：${provider.name}` : `发卡方 ID：${event.payload.providerId}`,
        );
      }

      case 'ProviderWebhookChangeSubmitted': {
        const provider = await this.readProvider(event.payload.providerId);
        const kindLabel = readWebhookChangeKindLabel(event.payload.kind);
        return createPayload(
          event,
          'provider',
          `发卡方 Webhook ${kindLabel}申请待审核`,
          provider ? `发卡方：${provider.name}` : `发卡方 ID：${event.payload.providerId}`,
        );
      }

      case 'PassTemplateCreated':
      case 'PassTemplateUpdateSubmitted': {
        const [provider, template] = await Promise.all([
          this.readProvider(event.payload.providerId),
          this.readTemplate(event.payload.templateId),
        ]);
        const templateName = template?.displayName ?? event.payload.templateId;
        const providerLabel = provider?.name ?? event.payload.providerId;
        return createPayload(
          event,
          'template',
          event.type === 'PassTemplateCreated' ? '新卡面模板待审核' : '卡面模板新版待审核',
          `发卡方：${providerLabel} · 模板：${templateName}（v${event.payload.version}）`,
        );
      }

      case 'PassTicketUpdateSubmitted': {
        const [provider, pass] = await Promise.all([
          this.readProvider(event.payload.providerId),
          this.readPass(event.payload.passId),
        ]);
        return createPayload(
          event,
          'ticket',
          '票券字段变更申请待审核',
          `发卡方：${provider?.name ?? event.payload.providerId} · 卡号：${
            pass?.publicNumber ?? event.payload.passId
          }`,
        );
      }

      case 'DisputeStatusChanged': {
        if (event.payload.toStatus !== 'Submitted' || event.actorType !== 'user') {
          return null;
        }
        const dispute = await this.readDispute(event.payload.disputeId);
        const username = dispute?.user?.username;
        const reason = event.payload.reason ?? dispute?.reason;
        return createPayload(
          event,
          'dispute',
          '新争议提交',
          [username ? `用户：${username}` : '', reason ? `原因：${reason}` : '']
            .filter(Boolean)
            .join(' · ') || `争议 ID：${event.payload.disputeId}`,
        );
      }

      case 'StorageAlertRaised': {
        return createPayload(
          event,
          'storage',
          '服务器存储空间告警',
          `磁盘：${event.payload.drive} · 剩余 ${formatBytes(
            event.payload.freeBytes,
          )} / 总计 ${formatBytes(event.payload.totalBytes)}`,
        );
      }

      default:
        return null;
    }
  }

  private async readProvider(providerId: string) {
    try {
      return await this.prisma.provider.findUnique({
        where: { id: providerId },
        select: { name: true, slug: true },
      });
    } catch {
      return null;
    }
  }

  private async readTemplate(templateId: string) {
    try {
      return await this.prisma.passTemplate.findUnique({
        where: { id: templateId },
        select: { displayName: true },
      });
    } catch {
      return null;
    }
  }

  private async readPass(passId: string) {
    try {
      return await this.prisma.pass.findUnique({
        where: { id: passId },
        select: { publicNumber: true },
      });
    } catch {
      return null;
    }
  }

  private async readUsername(userId: string) {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { username: true },
      });
      return user?.username ?? null;
    } catch {
      return null;
    }
  }

  private async readDispute(disputeId: string) {
    try {
      return await this.prisma.dispute.findUnique({
        where: { id: disputeId },
        select: {
          reason: true,
          user: {
            select: {
              username: true,
            },
          },
        },
      });
    } catch {
      return null;
    }
  }
}

function createPayload(
  event: DomainEvent,
  category: AdminActivityCategory,
  title: string,
  detail?: string,
): AdminActivityNotificationPayload {
  return {
    eventId: event.eventId,
    category,
    title,
    ...(detail ? { detail } : {}),
    actorType: event.actorType,
    occurredAt: event.occurredAt,
  };
}

function readApiKeyChangeKindLabel(kind: string): string {
  return (
    {
      CreateApiKey: '创建',
      RotateApiKey: '轮换',
      RevokeApiKey: '停用',
    }[kind] ?? '变更'
  );
}

function readWebhookChangeKindLabel(kind: string): string {
  return (
    {
      CreateEndpoint: '新增端点',
      UpdateEndpoint: '修改端点',
      RotateSecret: '轮换签名密钥',
      DeleteEndpoint: '删除端点',
    }[kind] ?? '变更'
  );
}

function readFlushIntervalSeconds(): number {
  const parsed = Number.parseInt(
    process.env.LDPASS_ADMIN_ACTIVITY_FLUSH_INTERVAL_SECONDS ?? '',
    10,
  );
  if (!Number.isFinite(parsed)) {
    return 30;
  }
  return Math.min(Math.max(parsed, 5), 3600);
}

function formatBytes(value: string | undefined): string {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '未知';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = bytes;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }
  return `${size.toFixed(unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}
