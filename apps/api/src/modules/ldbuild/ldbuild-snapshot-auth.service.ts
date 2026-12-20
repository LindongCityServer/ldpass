import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '../../framework.js';
import { isPlaceholderSecret } from '../../shared/auth/secret-config.js';
import { readHeader, type ApiRequestLike } from '../../shared/auth/request-context.js';
import {
  LDBUILD_SNAPSHOT_CLOCK_SKEW_SECONDS,
  LDBUILD_SNAPSHOT_NONCE_TTL_MS,
  LDBUILD_SNAPSHOT_PATH,
  LDBUILD_SNAPSHOT_SECRET_MIN_LENGTH,
  isLdbuildMcpEnabled,
} from './ldbuild.constants.js';

const timestampPattern = /^\d{10}$/;
const noncePattern = /^[A-Za-z0-9_-]{16,128}$/;
const signaturePattern = /^[0-9a-f]{64}$/i;

/**
 * ldbuild 网关拉取快照时的服务端认证。
 *
 * 只接受独立的 `LDBUILD_MCP_SECRET`（≥32 位），未配置或显式停用时失败关闭（503）；
 * 签名覆盖 `时间戳 + nonce + 固定路径`，时间窗 ±300s，nonce 10 分钟内不可重复。
 */
@Injectable()
export class LdbuildSnapshotAuthService {
  private readonly seenNonces = new Map<string, number>();

  requireAuthorized(request: ApiRequestLike): void {
    this.assertEnabled();

    const secret = this.readSecret();
    const authorization = readHeader(request, 'authorization')?.trim();
    const provided = authorization ? /^Bearer\s+(.+)$/i.exec(authorization)?.[1]?.trim() : undefined;
    if (!provided || !safeEqualText(provided, secret)) {
      throw new UnauthorizedException('ldbuild 快照接口认证失败。');
    }

    const timestamp = readHeader(request, 'x-ldbuild-timestamp')?.trim() ?? '';
    const nonce = readHeader(request, 'x-ldbuild-nonce')?.trim() ?? '';
    const signature = readHeader(request, 'x-ldbuild-signature')?.trim() ?? '';

    if (!timestampPattern.test(timestamp) || !noncePattern.test(nonce) || !signaturePattern.test(signature)) {
      throw new BadRequestException('ldbuild 快照请求头格式不正确。');
    }

    const timestampSeconds = Number.parseInt(timestamp, 10);
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSeconds - timestampSeconds) > LDBUILD_SNAPSHOT_CLOCK_SKEW_SECONDS) {
      throw new UnauthorizedException('ldbuild 快照请求时间戳超出允许窗口。');
    }

    const expected = createHmac('sha256', secret)
      .update(`${timestamp}\n${nonce}\n${LDBUILD_SNAPSHOT_PATH}`)
      .digest('hex');
    if (!safeEqualText(expected, signature.toLowerCase())) {
      throw new UnauthorizedException('ldbuild 快照请求签名无效。');
    }

    this.assertNonceUnused(nonce);
  }

  private assertEnabled(): void {
    if (!isLdbuildMcpEnabled()) {
      throw new ServiceUnavailableException('ldbuild MCP 接入未启用。');
    }
  }

  private readSecret(): string {
    const secret = process.env.LDBUILD_MCP_SECRET?.trim();
    if (!secret || secret.length < LDBUILD_SNAPSHOT_SECRET_MIN_LENGTH) {
      throw new ServiceUnavailableException(
        `ldbuild 快照接口未正确配置，请设置至少 ${LDBUILD_SNAPSHOT_SECRET_MIN_LENGTH} 位的 LDBUILD_MCP_SECRET。`,
      );
    }
    if (process.env.NODE_ENV === 'production' && isPlaceholderSecret(secret)) {
      throw new ServiceUnavailableException('LDBUILD_MCP_SECRET 仍是示例占位符，请替换为独立随机密钥。');
    }
    return secret;
  }

  private assertNonceUnused(nonce: string): void {
    const now = Date.now();
    for (const [value, seenAt] of this.seenNonces) {
      if (now - seenAt > LDBUILD_SNAPSHOT_NONCE_TTL_MS) {
        this.seenNonces.delete(value);
      }
    }
    if (this.seenNonces.has(nonce)) {
      throw new UnauthorizedException('ldbuild 快照请求 nonce 已被使用。');
    }
    this.seenNonces.set(nonce, now);
  }
}

function safeEqualText(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');
  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }
  return timingSafeEqual(leftBuffer, rightBuffer);
}
