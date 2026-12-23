import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  Controller,
  Body,
  Get,
  Post,
  Param,
  Req,
  HttpCode,
  Header,
  HttpException,
} from '../../framework.js';
import { SessionAuthService } from '../../shared/auth/session-auth.service.js';
import { readHeader, type ApiRequestLike } from '../../shared/auth/request-context.js';
import { PrismaService } from '../../shared/database/prisma.service.js';
import { ProviderApiKeyAuthService } from './provider-api-key-auth.service.js';

function fail(status: number, code: string): never {
  throw new HttpException({ code }, status);
}
function field(body: unknown, key: string) {
  if (!body || typeof body !== 'object' || Object.keys(body).length !== 1)
    fail(400, 'INVALID_REQUEST');
  if (!Object.hasOwn(body, key)) fail(400, 'INVALID_REQUEST');
  const v = (body as Record<string, unknown>)[key];
  if (typeof v !== 'string') fail(400, 'INVALID_REQUEST');
  return v;
}
function checkXuid(v: string) {
  if (!/^[1-9][0-9]{0,19}$/.test(v) || BigInt(v) > 18446744073709551615n)
    fail(400, 'INVALID_REQUEST');
  return v;
}
function digest(s: string) {
  return createHash('sha256').update(s).digest();
}
function settings() {
  const origin = process.env.GAME_WEB_ORIGIN,
    secret = process.env.GAME_TICKET_SECRET;
  if (
    !origin ||
    !secret ||
    secret.length < 32 ||
    !origin.startsWith('https://') ||
    new URL(origin).origin !== origin
  )
    fail(503, 'UNAVAILABLE');
  return { origin, secret };
}
function ticket(
  id: string,
  secret: string,
  instance: { id: string; providerId: string; apiKeyId: string },
) {
  return createHmac('sha256', secret)
    .update(JSON.stringify(['game:v1', id, instance.id, instance.providerId, instance.apiKeyId]))
    .digest('base64url');
}
function view(c: { id: string; xuid: string; expiresAt: Date }) {
  return { challengeId: c.id, xuid: c.xuid, expiresAt: c.expiresAt.toISOString() };
}

import { isUUID } from 'class-validator';
import { SecretHashService } from '../../shared/auth/secret-hash.service.js';
import {
  assertPinThrottleAllowed,
  recordPinThrottleFailure,
  resetPinThrottle,
} from '../../shared/auth/auth-throttle.js';
function positive(s: string) {
  return /^(0|[1-9]\d{0,11})(\.\d{1,6})?$/.test(s) && Number(s) > 0;
}
function snapshot(o: {
  id: string;
  instanceId: string;
  providerId: string;
  xuid: string;
  bindingId: string;
  targetPassId: string | null;
  externalOrderId: string | null;
  requestedValue: string;
  expiresAt: Date;
  status: string;
  revision: number;
}) {
  const {
    instanceId,
    providerId,
    xuid,
    bindingId,
    targetPassId,
    externalOrderId,
    requestedValue,
    expiresAt,
    status,
    revision,
  } = o;
  return {
    instanceId,
    providerId,
    xuid,
    bindingId,
    targetPassId,
    externalOrderId,
    requestedValue,
    expiresAt,
    status,
    revision,
    actionLinkId: o.id,
  };
}
@Controller()
export class GameController {
  constructor(
    private db: PrismaService,
    private auth: ProviderApiKeyAuthService,
    private session: SessionAuthService,
  ) {}
  private async machine(
    req: ApiRequestLike,
    scope: 'game:link' | 'game:passes' | 'game:claim' | 'game:use' | 'game:orders',
  ) {
    settings();
    if (!/^Bearer [^\s]+$/.test(readHeader(req, 'authorization') ?? ''))
      fail(401, 'UNAUTHENTICATED');
    if (req.method === 'POST') {
      const ts = readHeader(req, 'x-ldpass-timestamp') ?? '';
      if (
        !/^\d{10}$/.test(ts) ||
        !/^v1=[\w-]{43}$/.test(readHeader(req, 'x-ldpass-signature') ?? '')
      )
        fail(400, 'INVALID_REQUEST');
      if (Math.abs(Date.now() - Number(ts) * 1000) > 300000) fail(400, 'STALE_TIMESTAMP');
    }
    const { actor, signed } = await this.auth.authenticateGame(req, scope).catch((err) => {
      if (err instanceof HttpException && err.getStatus() === 401 && err.message.includes('签名'))
        fail(401, 'BAD_SIGNATURE');
      throw err;
    });
    const instance = await this.db.gameInstance.findUnique({ where: { apiKeyId: actor.apiKeyId } });
    if (!instance?.enabled || actor.providerId !== instance.providerId)
      fail(403, 'INSTANCE_DISABLED');
    return { instance, signed };
  }

  @Post('internal/game/link-challenges')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async start(@Req() req: ApiRequestLike, @Body() body: unknown) {
    const { instance, signed } = await this.machine(req, 'game:link');
    if (!signed) fail(400, 'INVALID_REQUEST');
    const { origin, secret } = settings(),
      xuid = checkXuid(field(body, 'xuid'));
    const id = randomUUID(),
      instanceId = instance.id,
      key = signed.idempotencyKey;
    const c = await this.db.gameChallenge
      .upsert({
        where: { instanceId_key: { instanceId, key } },
        update: {},
        create: {
          id,
          instanceId,
          xuid,
          key,
          requestHash: signed.requestHash,
          expiresAt: new Date(Date.now() + 300000),
          tokenHash: digest(ticket(id, secret, instance)).toString('hex'),
        },
      })
      .catch((e) => {
        if (e.code === 'P2002') fail(409, 'IN_PROGRESS');
        throw e;
      });
    if (c.requestHash !== signed.requestHash) fail(409, 'KEY_MISMATCH');
    if (c.bindingId) fail(409, 'ALREADY_USED');
    const token = ticket(c.id, secret, instance);
    if (c.revoked || c.expiresAt <= new Date() || digest(token).toString('hex') !== c.tokenHash)
      fail(410, 'EXPIRED');
    return { ...view(c), confirmUrl: origin + '/game-link#' + c.id + '.' + token };
  }

  @Get('internal/game/link-challenges/:id')
  @Header('Cache-Control', 'no-store')
  async read(@Req() req: ApiRequestLike, @Param('id') id: string) {
    const { instance } = await this.machine(req, 'game:link');
    const c = await this.db.gameChallenge.findFirst({ where: { id, instanceId: instance.id } });
    if (!c) fail(404, 'NOT_FOUND');
    if (c.revoked) return { ...view(c), status: 'REVOKED' };
    if (!c.bindingId)
      return { ...view(c), status: c.expiresAt <= new Date() ? 'EXPIRED' : 'PENDING' };
    const b = await this.db.gameBinding.findFirst({
      where: {
        id: c.bindingId,
        instanceId: instance.id,
        xuid: c.xuid,
        providerId: instance.providerId,
      },
    });
    if (!b) return { ...view(c), status: 'REVOKED' };
    if (
      !(await this.db.user.findFirst({
        where: { id: b.userId, status: 'Active' },
        select: { id: true },
      }))
    )
      fail(403, 'ACCOUNT_INACTIVE');
    return { ...view(c), status: 'BOUND', bindingId: b.id };
  }

  @Post('wallet/game-links/:id/preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  preview(@Req() req: ApiRequestLike, @Param('id') id: string, @Body() body: unknown) {
    return this.consume(req, id, body, false);
  }
  @Post('wallet/game-links/:id/confirm')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  confirm(@Req() req: ApiRequestLike, @Param('id') id: string, @Body() body: unknown) {
    return this.consume(req, id, body, true);
  }
  private async consume(req: ApiRequestLike, id: string, body: unknown, commit: boolean) {
    const { origin } = settings();
    if (
      readHeader(req, 'origin') !== origin ||
      readHeader(req, 'content-type')?.split(';')[0] !== 'application/json'
    )
      fail(403, 'SCOPE_DENIED');
    const user = await this.session.requireActiveUser(req).catch((e) => {
        if (e instanceof HttpException && e.getStatus() === 403) fail(403, 'ACCOUNT_INACTIVE');
        throw e;
      }),
      token = field(body, 'token');
    if (!/^[\w-]{32,256}$/.test(token)) fail(400, 'INVALID_REQUEST');
    return this.db
      .$transaction(async (tx) => {
        const c = await tx.gameChallenge.findUnique({ where: { id } });
        if (!c || !timingSafeEqual(Buffer.from(c.tokenHash, 'hex'), digest(token)))
          fail(404, 'NOT_FOUND');
        if (c.bindingId) fail(409, 'ALREADY_USED');
        if (c.revoked || c.expiresAt <= new Date()) fail(410, 'EXPIRED');
        const instance = await tx.gameInstance.findUnique({ where: { id: c.instanceId } });
        if (!instance?.enabled) fail(403, 'INSTANCE_DISABLED');
        if (!timingSafeEqual(digest(ticket(c.id, settings().secret, instance)), digest(token)))
          fail(410, 'EXPIRED');
        const key = await tx.providerApiKey.findFirst({
          where: {
            id: instance.apiKeyId,
            providerId: instance.providerId,
            revokedAt: null,
            provider: { status: 'Active' },
          },
        });
        if (
          !key ||
          !Array.isArray(key.scopes) ||
          !key.scopes.includes('game:link') ||
          (key.expiresAt && key.expiresAt <= new Date())
        )
          fail(403, 'SCOPE_DENIED');
        const owner = await tx.user.findFirst({
          where: { id: user.id, status: 'Active' },
          select: { username: true },
        });
        if (!owner) fail(403, 'ACCOUNT_INACTIVE');
        if (!commit) return { ...view(c), instanceName: instance.name, username: owner.username };
        const expected = readHeader(req, 'x-game-preview-account');
        if (expected !== undefined && expected !== encodeURIComponent(owner.username))
          fail(403, 'BINDING_CHANGED');
        const bindingId = randomUUID();
        const lock = await tx.gameChallenge.updateMany({
          where: { id, bindingId: null, revoked: false, expiresAt: { gt: new Date() } },
          data: { bindingId },
        });
        if (!lock.count) fail(409, 'ALREADY_USED');
        await tx.gameBinding.create({
          data: {
            id: bindingId,
            instanceId: c.instanceId,
            userId: user.id,
            xuid: c.xuid,
            providerId: instance.providerId,
          },
        });
        await tx.gameChallenge.updateMany({
          where: { instanceId: c.instanceId, xuid: c.xuid, bindingId: null },
          data: { revoked: true },
        });
        return { ...view(c), status: 'BOUND', bindingId };
      })
      .catch((e) => {
        if (e.code === 'P2002') fail(409, 'ALREADY_BOUND');
        if (e.code === 'P2034') fail(409, 'IN_PROGRESS');
        throw e;
      });
  }

  @Get('wallet/game-links')
  @Header('Cache-Control', 'no-store')
  async mine(@Req() req: ApiRequestLike) {
    settings();
    const user = await this.session.requireActiveUser(req);
    const bindings = await this.db.gameBinding.findMany({ where: { userId: user.id } });
    const instances = await this.db.gameInstance.findMany({
      where: { id: { in: bindings.map((b) => b.instanceId) } },
    });
    return bindings.map((b) => ({
      bindingId: b.id,
      xuid: b.xuid,
      instanceName: instances.find((i) => i.id === b.instanceId)?.name ?? '已停用实例',
    }));
  }

  @Post('wallet/game-links/:id/revoke')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async revoke(@Req() req: ApiRequestLike, @Param('id') id: string) {
    if (
      readHeader(req, 'origin') !== settings().origin ||
      readHeader(req, 'content-type')?.split(';')[0] !== 'application/json'
    )
      fail(403, 'SCOPE_DENIED');
    const user = await this.session.requireActiveUser(req);
    return this.db.$transaction(async (tx) => {
      const b = await tx.gameBinding.findFirst({ where: { id, userId: user.id } });
      if (!b) fail(404, 'NOT_FOUND');
      await tx.gameChallenge.updateMany({
        where: { instanceId: b.instanceId, xuid: b.xuid },
        data: { revoked: true },
      });
      await tx.gameBinding.delete({ where: { id: b.id } });
      return { status: 'REVOKED' };
    });
  }

  @Post('internal/game/claim-links')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  claim(@Req() req: ApiRequestLike, @Body() body: unknown) {
    return this.create(req, body, false);
  }
  @Post('internal/game/orders')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  order(@Req() req: ApiRequestLike, @Body() body: unknown) {
    return this.create(req, body, true);
  }
  private async create(req: ApiRequestLike, input: unknown, use: boolean) {
    const { instance: i, signed: s } = await this.machine(req, use ? 'game:use' : 'game:claim');
    const b = input as Record<string, string> &
      Record<
        'bindingId' | 'xuid' | 'externalOrderId' | 'templateId' | 'targetPassId' | 'requestedValue',
        string
      >;
    const names = use
      ? ['xuid', 'bindingId', 'externalOrderId', 'targetPassId', 'requestedValue']
      : ['xuid', 'bindingId', 'templateId'];
    if (
      !s ||
      !b ||
      Object.keys(b).length !== names.length ||
      names.some(
        (k) =>
          typeof b[k] !== 'string' || (!['xuid', 'requestedValue'].includes(k) && !isUUID(b[k])),
      )
    )
      fail(400, 'INVALID_REQUEST');
    const xuid = checkXuid(b.xuid),
      instanceId = i.id,
      providerId = i.providerId,
      key = s.idempotencyKey;
    if (use && !positive(b.requestedValue)) fail(400, 'INVALID_REQUEST');
    return this.db
      .$transaction(async (tx) => {
        const binding = await tx.gameBinding.findFirst({
          where: { id: b.bindingId, instanceId, providerId, xuid },
        });
        if (!binding) fail(403, 'BINDING_CHANGED');
        const userId = binding.userId;
        if (!(await tx.user.count({ where: { id: userId, status: 'Active' } })))
          fail(403, 'ACCOUNT_INACTIVE');
        const same = await tx.gameOperation.findFirst({ where: { instanceId, key } });
        if (same && same.requestHash !== s.requestHash) fail(409, 'KEY_MISMATCH');
        const old =
          same ??
          (use
            ? await tx.gameOperation.findFirst({
                where: { instanceId, externalOrderId: b.externalOrderId },
              })
            : null);
        if (
          old &&
          (old.bindingId !== b.bindingId ||
            (use &&
              (old.targetPassId !== b.targetPassId || old.requestedValue !== b.requestedValue)))
        )
          fail(409, 'ORDER_CONFLICT');
        if (old && old.status !== 'PENDING') fail(409, 'ALREADY_USED');
        if (old && old.expiresAt <= new Date()) fail(410, 'EXPIRED');
        const pass = use
          ? await tx.pass.findFirst({
              where: { id: b.targetPassId, providerId, userId, status: 'Active', archivedAt: null },
            })
          : null;
        if (use && (!pass || (pass.expiresAt && pass.expiresAt <= new Date())))
          fail(409, 'PASS_UNAVAILABLE');
        const templateId = pass?.templateId ?? b.templateId;
        const offer = await tx.gameOffer.findFirst({ where: { instanceId, templateId } });
        const value = use ? offer?.useValue : offer?.grantValue;
        const template = await tx.passTemplate.findFirst({
          where: { id: templateId, providerId, status: 'Active', benefitType: { not: 'access' } },
        });
        if (
          !template ||
          !value ||
          !positive(value) ||
          (use && value !== b.requestedValue) ||
          (template.benefitType === 'times' && value.includes('.'))
        )
          fail(409, 'PASS_UNAVAILABLE');
        if (old && value !== old.requestedValue) fail(409, 'ORDER_CONFLICT');
        const op =
          old ??
          (await tx.gameOperation.create({
            data: {
              instanceId,
              providerId,
              userId,
              xuid,
              bindingId: binding.id,
              templateId,
              key,
              requestHash: s.requestHash,
              requestedValue: value,
              targetPassId: pass?.id ?? null,
              externalOrderId: use ? b.externalOrderId : null,
              expiresAt: new Date(Date.now() + 300000),
            },
          }));
        if (!old && use)
          await tx.walletActionLink.create({
            data: {
              id: op.id,
              kind: 'use',
              providerId,
              targetPassId: pass!.id,
              requestedValue: value,
              externalReferenceId: b.externalOrderId,
              verificationMethod: 'pin',
              expiresAt: op.expiresAt,
              tokenHash: randomUUID(),
              createdByType: 'system',
            },
          });
        const url =
          settings().origin +
          '/game-operation#' +
          op.id +
          '.' +
          ticket('op:' + op.id, settings().secret, i);
        return use
          ? { ...snapshot(op), confirmUrl: url }
          : { tokenId: op.id, expiresAt: op.expiresAt, claimUrl: url };
      })
      .catch((e) => {
        if (['P2002', 'P2034'].includes(e.code)) fail(409, 'IN_PROGRESS');
        throw e;
      });
  }

  @Get('internal/game/orders/:id')
  @Header('Cache-Control', 'no-store')
  async lookup(@Req() req: ApiRequestLike, @Param('id') id: string) {
    const { instance: i } = await this.machine(req, 'game:orders');
    return this.db.$transaction(async (tx) => {
      const o = await tx.gameOperation.findFirst({
        where: { instanceId: i.id, providerId: i.providerId, externalOrderId: id },
      });
      if (!o) fail(404, 'NOT_FOUND');
      let status = o.status;
      if (status === 'PENDING') {
        const link = await tx.walletActionLink.findUnique({ where: { id: o.id } });
        if (!link || link.status === 'Consumed') status = 'REVIEW';
        else if (
          link.status === 'Revoked' ||
          !(await tx.gameBinding.count({ where: { id: o.bindingId } }))
        )
          status = 'CANCELLED';
        else if (o.expiresAt <= new Date() || link.status === 'Expired') status = 'EXPIRED';
      }
      if (status === 'SUCCEEDED') {
        const r = await tx.redemptionRequest.findUnique({ where: { id: o.redemptionRequestId! } });
        if (r?.status === 'Reversed') status = 'REVERSED';
        else if (
          r?.status !== 'Succeeded' ||
          r.userId !== o.userId ||
          r.passId !== o.targetPassId ||
          !(await tx.ledgerEntry.count({
            where: { idempotencyKey: 'action-link-use-ledger:' + o.id },
          }))
        )
          status = 'REVIEW';
      }
      if (status !== o.status)
        await tx.gameOperation.updateMany({
          where: { id: o.id, revision: o.revision },
          data: { status, revision: { increment: 1 } },
        });
      const result = await tx.gameOperation.findUniqueOrThrow({ where: { id: o.id } });
      return { ...snapshot(result), redemptionRequestId: result.redemptionRequestId };
    });
  }

  @Post('wallet/game-operations/:id')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async operate(@Req() req: ApiRequestLike, @Param('id') id: string, @Body() input: unknown) {
    const { origin, secret } = settings();
    if (
      readHeader(req, 'origin') !== origin ||
      readHeader(req, 'content-type')?.split(';')[0] !== 'application/json'
    )
      fail(403, 'SCOPE_DENIED');
    const user = await this.session.requireActiveUser(req);
    const b = input as { action: string; pin?: string; token: string };
    if (!b || !['preview', 'confirm', 'cancel'].includes(b.action) || typeof b.token !== 'string')
      fail(400, 'INVALID_REQUEST');
    const auth = await this.db.gameOperation.findFirst({ where: { id, userId: user.id } });
    if (!auth) fail(404, 'NOT_FOUND');
    const i = await this.db.gameInstance.findUnique({ where: { id: auth.instanceId } });
    if (
      !i?.enabled ||
      i.providerId !== auth.providerId ||
      !timingSafeEqual(digest(ticket('op:' + id, secret, i)), digest(b.token))
    )
      fail(403, 'SCOPE_DENIED');
    let pinHash: string | null = null;
    if (auth.targetPassId && b.action === 'confirm' && auth.status === 'PENDING') {
      pinHash = (await this.db.user.findUniqueOrThrow({ where: { id: user.id } })).pinHash;
      assertPinThrottleAllowed(user.id);
      if (
        !pinHash ||
        typeof b.pin !== 'string' ||
        b.pin.length > 64 ||
        !(await new SecretHashService().verifySecret(b.pin, pinHash, 'pin'))
      ) {
        recordPinThrottleFailure(user.id);
        fail(401, 'UNAUTHENTICATED');
      }
      resetPinThrottle(user.id);
    }
    return this.db
      .$transaction(async (tx) => {
        const o = await tx.gameOperation.findUniqueOrThrow({ where: { id } });
        const {
          userId,
          instanceId,
          providerId,
          templateId,
          requestedValue: value,
          targetPassId: passId,
        } = o;
        const key = await tx.providerApiKey.findFirst({
          where: { id: i.apiKeyId, providerId, provider: { status: 'Active' }, revokedAt: null },
        });
        const owner = await tx.user.findFirst({ where: { id: userId, status: 'Active' } });
        if (
          !owner ||
          !key ||
          (key.expiresAt && key.expiresAt <= new Date()) ||
          !Array.isArray(key.scopes) ||
          !key.scopes.includes(passId ? 'game:use' : 'game:claim') ||
          !(await tx.gameInstance.count({
            where: { id: instanceId, enabled: true, apiKeyId: i.apiKeyId, providerId },
          })) ||
          !(await tx.gameBinding.count({
            where: { id: o.bindingId, userId, xuid: o.xuid, instanceId, providerId },
          }))
        )
          fail(403, 'BINDING_CHANGED');
        if (o.status !== 'PENDING') return { status: o.status };
        const now = new Date();
        const link = passId ? await tx.walletActionLink.findUnique({ where: { id } }) : null;
        const finish = async (status: string) => {
          const updated = await tx.gameOperation.updateMany({
            where: { id, status: 'PENDING' },
            data: { status, revision: { increment: 1 } },
          });
          if (!updated.count) fail(409, 'IN_PROGRESS');
          if (passId)
            await tx.walletActionLink.updateMany({
              where: { id, status: 'Active' },
              data: { status: status === 'EXPIRED' ? 'Expired' : 'Revoked' },
            });
          return { status };
        };
        if (o.expiresAt <= now) return finish('EXPIRED');
        if (b.action === 'cancel' || (passId && link?.status !== 'Active'))
          return finish('CANCELLED');
        const t = await tx.passTemplate.findFirst({
          where: { id: templateId, providerId, status: 'Active', benefitType: { not: 'access' } },
        });
        const offer = await tx.gameOffer.findFirst({ where: { instanceId, templateId } });
        if (!t || (passId ? offer?.useValue : offer?.grantValue) !== value) return finish('FAILED');
        const pass = passId
          ? await tx.pass.findFirst({
              where: {
                id: passId,
                userId,
                providerId,
                templateId,
                status: 'Active',
                archivedAt: null,
              },
            })
          : null;
        if (
          passId &&
          (!pass ||
            (pass.expiresAt && pass.expiresAt <= now) ||
            pass.balanceValue.minus(pass.frozenValue).lt(value))
        )
          return finish('FAILED');
        const version = await tx.passTemplateVersion.findFirst({
          where: {
            id: pass?.templateVersionId ?? t.activeVersionId ?? '',
            templateId,
            status: { in: ['Approved', 'Active'] },
          },
        });
        if (
          !version ||
          (!owner.serverAccountVerified &&
            version.rules &&
            typeof version.rules === 'object' &&
            !Array.isArray(version.rules) &&
            version.rules.requireServerVerifiedUser === true)
        )
          return finish('FAILED');
        if (b.action === 'preview')
          return {
            status: o.status,
            title: version.title,
            instance: i.name,
            value,
            unit: t.benefitType,
            passId,
            order: o.externalOrderId,
            xuid: o.xuid,
          };
        const ledger = {
          providerId,
          userId,
          benefitType: t.benefitType,
          createdByType: 'user' as const,
          createdById: userId,
          referenceId: id,
        };
        if (!pass) {
          const grantKey = userId + ':' + templateId;
          if (
            (await tx.gameOperation.count({ where: { grantKey } })) ||
            (await tx.pass.count({ where: { userId, templateId } }))
          )
            return finish('FAILED');
          const granted = await tx.pass.create({
            data: {
              providerId,
              userId,
              templateId,
              templateVersionId: version.id,
              balanceValue: value,
              addedAt: now,
              status: 'Active',
            },
          });
          await tx.ledgerEntry.create({
            data: {
              ...ledger,
              passId: granted.id,
              beforeValue: '0',
              afterValue: value,
              changeValue: value,
              reason: 'issue',
              referenceType: 'GameOperation',
              idempotencyKey: 'game-grant:' + id,
            },
          });
          await tx.gameOperation.update({ where: { id }, data: { grantKey } });
          return finish('SUCCEEDED');
        }
        if (!pinHash || pinHash !== owner.pinHash) fail(403, 'ACCOUNT_INACTIVE');
        const after = pass.balanceValue.minus(value);
        const changed = await tx.pass.updateMany({
          where: {
            id: pass.id,
            userId,
            status: 'Active',
            balanceValue: pass.balanceValue,
            frozenValue: pass.frozenValue,
          },
          data: { balanceValue: after, status: after.eq(0) ? 'UsedUp' : 'Active' },
        });
        if (!changed.count) fail(409, 'IN_PROGRESS');
        const r = await tx.redemptionRequest.create({
          data: {
            userId,
            providerId,
            passId: pass.id,
            requestedValue: value,
            verificationMethod: 'pin',
            status: 'Succeeded',
            expiresAt: o.expiresAt,
            idempotencyKey: 'action-link-use:' + id,
          },
        });
        await tx.ledgerEntry.create({
          data: {
            ...ledger,
            passId: pass.id,
            beforeValue: pass.balanceValue,
            afterValue: after,
            changeValue: '-' + value,
            reason: 'use',
            referenceType: 'WalletActionLink',
            idempotencyKey: 'action-link-use-ledger:' + id,
          },
        });
        if (
          !(
            await tx.walletActionLink.updateMany({
              where: { id, status: 'Active' },
              data: { status: 'Consumed', consumedAt: now, consumedByUserId: userId },
            })
          ).count
        )
          fail(409, 'IN_PROGRESS');
        await tx.gameOperation.update({
          where: { id },
          data: { redemptionRequestId: r.id, status: 'SUCCEEDED', revision: { increment: 1 } },
        });
        return { status: 'SUCCEEDED' };
      })
      .catch((e) => {
        if (['P2002', 'P2034'].includes(e.code)) fail(409, 'IN_PROGRESS');
        throw e;
      });
  }
  @Get('internal/game/players/:xuid/passes')
  @Header('Cache-Control', 'no-store')
  async passes(@Req() req: ApiRequestLike, @Param('xuid') xuid: string) {
    const { instance } = await this.machine(req, 'game:passes');
    checkXuid(xuid);
    return this.db.$transaction(async (tx) => {
      const b = await tx.gameBinding.findFirst({
        where: { instanceId: instance.id, providerId: instance.providerId, xuid },
      });
      if (!b) fail(403, 'NOT_BOUND');
      if (
        !(await tx.user.findFirst({
          where: { id: b.userId, status: 'Active' },
          select: { id: true },
        }))
      )
        fail(403, 'ACCOUNT_INACTIVE');
      const rows = await tx.pass.findMany({
        where: {
          userId: b.userId,
          providerId: b.providerId,
          template: { providerId: b.providerId, benefitType: { not: 'access' } },
        },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          status: true,
          balanceValue: true,
          frozenValue: true,
          expiresAt: true,
          template: { select: { benefitType: true } },
          templateVersion: { select: { title: true } },
        },
      });
      return {
        xuid,
        bindingId: b.id,
        passes: rows.map((p) => ({
          passId: p.id,
          title: Array.from(p.templateVersion.title).slice(0, 128).join('') || '未命名卡',
          benefitType: p.template.benefitType,
          status: p.status,
          balanceValue: p.balanceValue.toFixed(),
          frozenValue: p.frozenValue.toFixed(),
          expiresAt: p.expiresAt?.toISOString() ?? null,
        })),
      };
    });
  }
}
