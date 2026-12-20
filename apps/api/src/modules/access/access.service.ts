import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Prisma } from '@ldpass/database';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '../../framework.js';
import { PrismaService } from '../../shared/database/prisma.service.js';
import { readHeader, type ApiRequestLike } from '../../shared/auth/request-context.js';
import { isPlaceholderSecret } from '../../shared/auth/secret-config.js';
import type { CreateAccessKeyDto } from './dto.js';

const prefix = 'ldp_access_v1_';
const include = { pass: { include: { user: true, provider: true, template: true, templateVersion: true } } } as const;
type KeyRecord = Prisma.AccessKeyGetPayload<{ include: typeof include }>;
export type AccessAssertion = { active: false; keyId?: string } | {
  active: true; keyId: string; userId: string; passId: string; providerId: string;
  templateId: string; serverAccountVerified: boolean; readOnly: boolean; expiresAt: string;
};

@Injectable()
export class AccessService {
  constructor(private readonly prisma: PrismaService) {}

  requireInternal(request: ApiRequestLike): void {
    const secret = process.env.LDPASS_ACCESS_SECRET?.trim();
    const previous = process.env.LDPASS_ACCESS_SECRET_PREVIOUS?.trim();
    const validConfig = (value: string) => /^[\x21-\x7e]{32,256}$/.test(value) && !isPlaceholderSecret(value);
    const otherSecrets = ['SESSION_SECRET', 'PASSWORD_PEPPER', 'PIN_PEPPER', 'QQ_BOT_LINK_SECRET', 'PROVIDER_API_KEY_SECRET', 'WEBHOOK_SECRET_ENCRYPTION_KEY'];
    if (!secret || !validConfig(secret) || (previous && !validConfig(previous)) ||
      otherSecrets.some((name) => process.env[name]?.trim() === secret || (!!previous && process.env[name]?.trim() === previous))) {
      throw new ServiceUnavailableException('访问凭证内部接口尚未配置独立服务密钥。');
    }
    const authorization = readHeader(request, 'authorization') ?? '';
    const supplied = /^Bearer ([\x21-\x7e]{32,256})$/i.exec(authorization)?.[1] ?? '';
    const digest = (text: string) => createHash('sha256').update(text).digest();
    const currentMatches = timingSafeEqual(digest(supplied), digest(secret));
    const previousMatches = timingSafeEqual(digest(supplied), digest(previous ?? secret));
    if (!supplied || (!currentMatches && !(previous && previousMatches))) {
      throw new UnauthorizedException('内部服务认证失败。');
    }
  }

  async list(userId: string, passId: string) {
    await this.ownedPass(userId, passId);
    const records = await this.prisma.accessKey.findMany({ where: { userId, passId }, orderBy: { createdAt: 'desc' } });
    return { keys: records.map(keyView) };
  }

  async create(userId: string, passId: string, dto: CreateAccessKeyDto) {
    const name = dto.name.trim();
    if (!name || name.length > 48 || ![7, 30, 90, 180].includes(dto.expiresInDays)) {
      throw new BadRequestException('请输入设备名称并选择有效期。');
    }
    const token = `${prefix}${randomBytes(32).toString('base64url')}`;
    const now = new Date();
    const record = await this.prisma.$transaction(async (tx) => {
      // 同一证件串行执行数量检查和签发，防止并发绕过五把密钥上限。
      const owned = await tx.pass.updateMany({ where: { id: passId, userId }, data: { updatedAt: now } });
      if (!owned.count) throw new NotFoundException('凭证不存在。');
      const pass = await tx.pass.findUniqueOrThrow({ where: { id: passId }, include: include.pass.include });
      if (!validPass(pass, userId, now)) throw new ForbiddenException('当前凭证不可用于签发访问密钥。');
      const count = await tx.accessKey.count({ where: { passId, revokedAt: null, expiresAt: { gt: now } } });
      if (count >= 5) throw new ConflictException('每张凭证最多保留 5 把有效访问密钥。');
      const expiresAt = new Date(Math.min(now.getTime() + dto.expiresInDays * 86400000, pass.expiresAt?.getTime() ?? Infinity));
      const key = await tx.accessKey.create({ data: {
        userId, passId, name, prefix: `${token.slice(0, prefix.length + 8)}…`, tokenHash: hashToken(token),
        readOnly: dto.readOnly ?? false, expiresAt,
      } });
      await tx.auditLog.create({ data: { eventType: 'AccessKeyCreated', actorType: 'user', actorId: userId,
        subjectType: 'access_key', subjectId: key.id, summary: { passId, name, readOnly: key.readOnly, expiresAt: expiresAt.toISOString() } } });
      await tx.outboxEvent.create({ data: { type: 'AccessKeyCreated', payload: {
        providerId: pass.providerId, passId, keyId: key.id, userId,
      } } });
      return key;
    });
    return { key: keyView(record), token };
  }

  async revoke(userId: string, passId: string, keyId: string) {
    const pass = await this.ownedPass(userId, passId);
    return this.prisma.$transaction(async (tx) => {
      const key = await tx.accessKey.findFirst({ where: { id: keyId, userId, passId } });
      if (!key) throw new NotFoundException('访问密钥不存在。');
      if (!key.revokedAt) {
        const changed = await tx.accessKey.updateMany({ where: { id: keyId, revokedAt: null }, data: { revokedAt: new Date() } });
        if (changed.count) {
          await tx.auditLog.create({ data: { eventType: 'AccessKeyRevoked', actorType: 'user', actorId: userId,
            subjectType: 'access_key', subjectId: keyId, summary: { passId } } });
          await tx.outboxEvent.create({ data: { type: 'AccessKeyRevoked', payload: {
            providerId: pass.providerId, passId, keyId, userId,
          } } });
        }
      }
      return { key: keyView(await tx.accessKey.findUniqueOrThrow({ where: { id: keyId } })) };
    });
  }

  async introspect(token: string): Promise<AccessAssertion> {
    if (!/^ldp_access_v1_[A-Za-z0-9_-]{43}$/.test(token)) return { active: false };
    const key = await this.prisma.accessKey.findUnique({ where: { tokenHash: hashToken(token) }, include });
    return key ? this.assertion(key) : { active: false };
  }

  async status(keyIds: string[]) {
    const keys = await this.prisma.accessKey.findMany({ where: { id: { in: keyIds } }, include });
    const mapped = new Map(keys.map((key) => [key.id, key]));
    const results = [];
    for (const keyId of keyIds) {
      const key = mapped.get(keyId);
      results.push(key ? await this.assertion(key) : { active: false as const, keyId });
    }
    return { results };
  }

  private async assertion(key: KeyRecord): Promise<AccessAssertion> {
    const now = new Date();
    if (key.revokedAt || key.expiresAt <= now) return { active: false, keyId: key.id };
    if (!validPass(key.pass, key.userId, now)) {
      // 发现暂停或主体变更时永久撤销已签发密钥，恢复资格后需重新签发。
      await this.prisma.accessKey.updateMany({ where: { id: key.id, revokedAt: null }, data: { revokedAt: now } });
      return { active: false, keyId: key.id };
    }
    const expiresAt = new Date(Math.min(key.expiresAt.getTime(), key.pass.expiresAt?.getTime() ?? Infinity));
    return { active: true, keyId: key.id, userId: key.userId, passId: key.passId,
      providerId: key.pass.providerId, templateId: key.pass.templateId,
      serverAccountVerified: key.pass.user!.serverAccountVerified, readOnly: key.readOnly, expiresAt: expiresAt.toISOString() };
  }

  private async ownedPass(userId: string, passId: string) {
    const pass = await this.prisma.pass.findFirst({ where: { id: passId, userId }, include: { template: true } });
    if (!pass || pass.template.benefitType !== 'access') throw new NotFoundException('访问凭证不存在。');
    return pass;
  }
}

function hashToken(token: string): string { return createHash('sha256').update(token).digest('hex'); }
function keyView(key: { id: string; name: string; prefix: string; readOnly: boolean; createdAt: Date; expiresAt: Date; revokedAt: Date | null }) {
  return { id: key.id, name: key.name, prefix: key.prefix, readOnly: key.readOnly,
    createdAt: key.createdAt.toISOString(), expiresAt: key.expiresAt.toISOString(), revokedAt: key.revokedAt?.toISOString() ?? null };
}
function validPass(pass: KeyRecord['pass'], userId: string, now: Date): boolean {
  const rules = pass.templateVersion.rules as Record<string, unknown> | null;
  return pass.userId === userId && pass.user?.status === 'Active' && pass.status === 'Active' && !pass.archivedAt &&
    (!pass.expiresAt || pass.expiresAt > now) && pass.provider.status === 'Active' && pass.template.status === 'Active' &&
    pass.template.category === 'identity_key' && pass.template.benefitType === 'access' &&
    pass.templateVersion.status === 'Approved' &&
    (!rules?.requireServerVerifiedUser || pass.user.serverAccountVerified);
}
