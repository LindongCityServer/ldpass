import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '../../framework.js';
import type { ActorType, DomainEvent, DomainEventType } from '@ldpass/contracts';
import type { Prisma } from '@ldpass/database';
import type { EventBus } from '@ldpass/event-bus';
import { EVENT_BUS } from '@ldpass/event-bus';
import { PrismaService } from '../../shared/database/prisma.service.js';

const auditedEventTypes: DomainEventType[] = [
  'UserRegistrationSubmitted',
  'UserRegistrationApproved',
  'UserRegistrationRejected',
  'ServerVerificationCodeIssued',
  'ServerVerificationCodeRotated',
  'ServerAccountVerified',
  'DeviceLoginVerified',
  'DeviceLoginApprovalRequested',
  'DeviceLoginApprovalApproved',
  'DeviceLoginApprovalRejected',
  'DeviceLoginApprovalCompleted',
  'DeviceLoginApprovalExpired',
  'ExternalClientSessionIssued',
  'ServerAccountRebound',
  'DeviceBound',
  'LoginDeviceRecorded',
  'LoginDeviceSignedOut',
  'PinVerificationSucceeded',
  'ExternalAccountVerificationRequested',
  'ExternalAccountVerificationSucceeded',
  'UserRegistered',
  'UserLoggedIn',
  'UserAccountDeleted',
  'UserSuspended',
  'UserUnsuspended',
  'UserDeletedByAdmin',
  'UserRoleChanged',
  'AdminApiTokenCreated',
  'AdminApiTokenRevoked',
  'UserPreferencesUpdated',
  'UserAvatarChangeSubmitted',
  'UserAvatarChangeApproved',
  'UserAvatarChangeRejected',
  'UserAvatarReverted',
  'QqLinkRevoked',
  'QqConnectBindingRevoked',
  'CredentialChanged',
  'ProviderSubmitted',
  'ProviderCreatedByAdmin',
  'ProviderAccountCreated',
  'ProviderApproved',
  'ProviderRejected',
  'ProviderSuspended',
  'ProviderUnsuspended',
  'ProviderArchived',
  'ProviderLoggedIn',
  'ProviderProfileChangeSubmitted',
  'ProviderProfileChangeApproved',
  'ProviderProfileChangeRejected',
  'ProviderApiKeyCreateSubmitted',
  'ProviderApiKeyCreateApproved',
  'ProviderApiKeyCreateRejected',
  'ProviderApiKeyCreated',
  'ProviderApiKeySecretClaimed',
  'ProviderApiKeyChangeSubmitted',
  'ProviderApiKeyChangeApproved',
  'ProviderApiKeyChangeRejected',
  'ProviderApiKeyRotated',
  'ProviderApiKeyRevoked',
  'ProviderWebhookEndpointCreateSubmitted',
  'ProviderWebhookEndpointCreateApproved',
  'ProviderWebhookEndpointCreateRejected',
  'ProviderWebhookChangeSubmitted',
  'ProviderWebhookChangeApproved',
  'ProviderWebhookChangeRejected',
  'ProviderWebhookEndpointCreated',
  'ProviderWebhookSecretClaimed',
  'ProviderWebhookEndpointUpdated',
  'ProviderWebhookSecretRotated',
  'ProviderWebhookEndpointDeleted',
  'ProviderWebhookDeliveryRetryRequested',
  'ClientApplicationCreated',
  'ClientApplicationUpdated',
  'ClientApplicationProviderBindingChanged',
  'ClientApplicationDeleted',
  'PassTemplateCreated',
  'PassTemplateUpdateSubmitted',
  'PassTemplateApproved',
  'PassTemplateRejected',
  'CardTemplateVariantCreated',
  'CardTemplateVariantUpdated',
  'CardTemplateVariantDeleted',
  'PassIssued',
  'PassAddedToWallet',
  'PassOrderUpdated',
  'PassTransferRequested',
  'PassTransferAccepted',
  'PassTransferRejected',
  'PassTransferCancelled',
  'PassTopUpRequested',
  'PassTopUpSucceeded',
  'PassTopUpFailed',
  'PassTopUpExpired',
  'PassTopUpCancelled',
  'PassTopUpReversed',
  'WalletActionLinkCreated',
  'WalletActionLinkConsumed',
  'WalletActionLinkExpired',
  'WalletActionLinkRevoked',
  'WalletActionLinkTargetSelected',
  'AddPassTokenRevoked',
  'AddPassTokenReissued',
  'PassBalanceChanged',
  'PassTicketStatusUpdated',
  'PassTicketUpdateSubmitted',
  'PassTicketUpdateApproved',
  'PassTicketUpdateRejected',
  'PassExpirationReminderCreated',
  'UserNotificationRead',
  'AdminBalanceAdjustmentRequested',
  'AdminBalanceAdjustmentApproved',
  'DisputeStatusChanged',
  'ServerLocationVerified',
  'PassUseRequested',
  'PassUseSucceeded',
  'PassUseFailed',
  'PassUseCancelled',
  'PassFrozen',
  'PassUnfrozen',
  'PassDeleted',
  'PlatformThemeScheduleUpdated',
  'LegalDocumentUpdated',
  'PlatformStatusUpdated',
  'StorageAlertRaised',
  'StorageAlertResolved',
  'QqLinkCodeIssued',
  'QqLinkCodeConsumeSucceeded',
  'QqLinkCodeConsumeFailed',
  'QqLinkTokenIssued',
  'QqLinkTokenClaimed',
  'QqLinkTokenClaimFailed',
  'QqLinkTokenConsumeSucceeded',
  'QqLinkTokenConsumeFailed',
  'QqLinkGroupConfirmSucceeded',
  'QqLinkGroupConfirmFailed',
  'QqLinkRevoked',
  'QqLinkUnlinkFailed',
];

@Injectable()
export class AuditEventSubscriberService implements OnModuleInit, OnModuleDestroy {
  private readonly unsubscribeCallbacks: Array<() => void> = [];

  constructor(
    private readonly prisma: PrismaService,
    @Inject(EVENT_BUS) private readonly eventBus: EventBus,
  ) {}

  onModuleInit(): void {
    for (const eventType of auditedEventTypes) {
      const unsubscribe = this.eventBus.subscribe(eventType, async (event) => {
        await this.persistEvent(event);
      });
      this.unsubscribeCallbacks.push(unsubscribe);
    }
  }

  onModuleDestroy(): void {
    for (const unsubscribe of this.unsubscribeCallbacks.splice(0)) {
      unsubscribe();
    }
  }

  private async persistEvent(event: DomainEvent): Promise<void> {
    const subject = this.readSubject(event);
    const payload = this.toJson(event.payload);
    const summary = this.toJson({
      eventId: event.eventId,
      occurredAt: event.occurredAt,
      payload,
    });
    const outboxPayload = this.toJson({
      eventId: event.eventId,
      occurredAt: event.occurredAt,
      actorType: event.actorType,
      actorId: event.actorId,
      traceId: event.traceId ?? null,
      payload,
    });

    await this.prisma.$transaction([
      this.prisma.auditLog.create({
        data: {
          eventType: event.type,
          actorType: event.actorType,
          actorId: event.actorId,
          subjectType: subject.subjectType,
          subjectId: subject.subjectId,
          traceId: event.traceId ?? null,
          summary,
          context: this.toJson({ payload }),
          contextHash: event.eventId,
          retentionPolicy: 'permanent',
          createdAt: new Date(event.occurredAt),
        },
      }),
      this.prisma.outboxEvent.create({
        data: {
          type: event.type,
          payload: outboxPayload,
          traceId: event.traceId ?? null,
        },
      }),
    ]);
  }

  private readSubject(event: DomainEvent): {
    subjectType: string;
    subjectId: string;
  } {
    const payload = event.payload as Record<string, unknown>;
    const orderedSubjectKeys = [
      'adminApiTokenId',
      'qqLinkId',
      'bindingId',
      'codeId',
      'tokenId',
      'topUpId',
      'avatarChangeRequestId',
      'apiKeyChangeRequestId',
      'webhookChangeRequestId',
      'profileChangeRequestId',
      'ticketUpdateRequestId',
      'addPassTokenId',
      'actionLinkId',
      'userId',
      'providerId',
      'providerAccountId',
      'endpointId',
      'deliveryId',
      'apiKeyId',
      'previousApiKeyId',
      'nextApiKeyId',
      'clientApplicationId',
      'templateId',
      'variantId',
      'passId',
      'transferId',
      'requestId',
      'disputeId',
      'adjustmentId',
      'notificationId',
      'alertId',
      'key',
      'verificationId',
      'approvalId',
      'deviceId',
      'sessionId',
      'updatedBy',
    ];

    for (const key of orderedSubjectKeys) {
      const value = payload[key];
      if (typeof value === 'string' && value.length > 0) {
        return {
          subjectType: this.toSubjectType(key, event.actorType),
          subjectId: value,
        };
      }
    }

    return {
      subjectType: 'event',
      subjectId: event.eventId,
    };
  }

  private toSubjectType(key: string, fallbackActorType: ActorType): string {
    const subjectTypes: Record<string, string> = {
      adminApiTokenId: 'admin_api_token',
      adjustmentId: 'admin_balance_adjustment',
      alertId: 'storage_alert',
      approvalId: 'device_login_approval',
      clientApplicationId: 'client_application',
      codeId: 'qq_link_code',
      tokenId: 'qq_link_token',
      qqLinkId: 'qq_link',
      bindingId: 'qq_connect_binding',
      deviceId: 'device',
      disputeId: 'dispute',
      endpointId: 'provider_webhook_endpoint',
      deliveryId: 'provider_webhook_delivery',
      key: 'legal_document',
      passId: 'pass',
      apiKeyChangeRequestId: 'provider_api_key_change_request',
      avatarChangeRequestId: 'user_avatar_change_request',
      apiKeyId: 'provider_api_key',
      nextApiKeyId: 'provider_api_key',
      previousApiKeyId: 'provider_api_key',
      providerId: 'provider',
      providerAccountId: 'provider_account',
      webhookChangeRequestId: 'provider_webhook_change_request',
      profileChangeRequestId: 'provider_profile_change_request',
      requestId: 'redemption_request',
      sessionId: 'auth_session',
      notificationId: 'user_notification',
      templateId: 'pass_template',
      transferId: 'pass_transfer',
      topUpId: 'pass_top_up',
      ticketUpdateRequestId: 'pass_ticket_update_request',
      actionLinkId: 'wallet_action_link',
      addPassTokenId: 'add_pass_token',
      variantId: 'card_template_variant',
      updatedBy: fallbackActorType,
      userId: 'user',
      verificationId: 'server_verification',
    };

    return subjectTypes[key] ?? 'event';
  }

  private toJson(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
  }
}
