import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Body, Controller, ForbiddenException, Post, Req, Res } from '../../framework.js';
import { SessionAuthService } from '../../shared/auth/session-auth.service.js';
import {
  readHeader,
  type ApiRequestLike,
  type ApiResponseLike,
} from '../../shared/auth/request-context.js';
import { PrismaService } from '../../shared/database/prisma.service.js';

type Grant = { userId: string; sessionId: string; account: string; xuid: string; until: number };
function roster() {
  const names = new Map<string, string>();
  const ids = new Set<string>();
  const folded = new Set<string>();
  const path = process.env.LINDONG_XUID_ROSTER;
  if (!path) return names;
  const rows = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(rows) || !rows.length) throw Error('Empty Xbox roster');
  for (const { account, xuid } of rows) {
    if (typeof account !== 'string' || !account || account.trim() !== account ||
        typeof xuid !== 'string' || !/^[1-9][0-9]{5,19}$/.test(xuid) ||
        BigInt(xuid) > BigInt('18446744073709551615') ||
        ids.has(xuid) || folded.has(account.toLowerCase())) throw Error('Invalid Xbox roster');
    names.set(account, xuid);
    folded.add(account.toLowerCase());
    ids.add(xuid);
  }
  return names;
}
const valid = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{43}$/.test(v);
const digest = (s: string) => createHash('sha256').update(s).digest('base64url');
function deny(): never {
  throw new ForbiddenException('临东客户端授权无效或已过期');
}
function issue<T extends Grant>(map: Map<string, T>, grant: T) {
  for (const [key, g] of map) if (g.until <= Date.now()) map.delete(key);
  if (map.size >= 4096) deny();
  const value = randomBytes(32).toString('base64url');
  map.set(digest(value), grant);
  return value;
}
function member(user: {
  id: string;
  status: string;
  serverAccountVerified: boolean;
  serverAccountName: string | null;
}) {
  if (user.status !== 'Active' || !user.serverAccountVerified || !user.serverAccountName?.trim())
    deny();
  return user.serverAccountName;
}

@Controller('lindong-client')
export class LindongController {
  private readonly players = roster();
  private readonly permits = new Map<string, Grant>();
  private readonly codes = new Map<string, Grant & { challenge: string }>();
  private readonly sessions = new Map<string, Grant>();
  constructor(
    private readonly auth: SessionAuthService,
    private readonly db: PrismaService,
  ) {}

  private async check(g: Grant) {
    if (g.until <= Date.now()) deny();
    const row = await this.db.authSession.findUnique({
      where: { id: g.sessionId },
      select: {
        revokedAt: true,
        expiresAt: true,
        user: {
          select: { id: true, status: true, serverAccountName: true, serverAccountVerified: true },
        },
      },
    });
    if (
      !row ||
      row.revokedAt ||
      row.expiresAt.getTime() <= Date.now() ||
      row.user.id !== g.userId ||
      member(row.user) !== g.account || this.players.get(g.account) !== g.xuid
    )
      deny();
  }

  @Post('approve')
  async approve(
    @Req() req: ApiRequestLike,
    @Body() data: Record<string, unknown>,
    @Res() res: ApiResponseLike,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    if (
      readHeader(req, 'origin') !== 'https://ldpass.shangxiaoguan.top' ||
      readHeader(req, 'x-lindong-client') !== 'approve' ||
      !valid(data?.challenge)
    )
      deny();
    const { user, sessionId } = await this.auth.requireActiveSession(req);
    const account = member(user);
    const xuid = this.players.get(account);
    if (!xuid) deny();
    return {
      code: issue(this.codes, {
        userId: user.id,
        sessionId,
        account,
        xuid,
        challenge: data.challenge,
        until: Date.now() + 60000,
      }),
    };
  }

  @Post('exchange')
  async exchange(@Body() data: Record<string, unknown>, @Res() res: ApiResponseLike) {
    res.setHeader('Cache-Control', 'no-store');
    if (!valid(data?.code) || !valid(data?.verifier)) deny();
    const key = digest(data.code);
    const g = this.codes.get(key);
    if (!g || digest(data.verifier) !== g.challenge) deny();
    this.codes.delete(key);
    await this.check(g);
    return {
      account: g.account,
      xuid: g.xuid,
      token: issue(this.sessions, {
        userId: g.userId,
        sessionId: g.sessionId,
        account: g.account,
        xuid: g.xuid,
        until: Date.now() + 1800000,
      }),
    };
  }

  @Post('launch')
  async launch(@Req() req: ApiRequestLike, @Res() res: ApiResponseLike,
    @Body() data: Record<string, unknown>) {
    res.setHeader('Cache-Control', 'no-store');
    const token = readHeader(req, 'authorization')?.match(/^Bearer ([\w-]{43})$/)?.[1];
    const g = token && this.sessions.get(digest(token));
    if (!g || data?.xuid !== g.xuid) deny();
    await this.check(g);
    const host = process.env.LINDONG_BDS_HOST || '';
    const port = Number(process.env.LINDONG_BDS_PORT);
    if (!/^[a-zA-Z0-9.-]{1,253}$/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535)
      deny();
    this.permits.set(g.xuid, { ...g, until: Math.min(g.until, Date.now() + 180000) });
    return { allowed: true, host, port, xuid: g.xuid };
  }

  @Post('permits')
  async listPermits(@Req() req: ApiRequestLike, @Res() res: ApiResponseLike) {
    res.setHeader('Cache-Control', 'no-store');
    const key = process.env.LINDONG_BDS_KEY;
    const supplied = readHeader(req, 'authorization')?.match(/^Bearer ([\w-]{43})$/)?.[1];
    if (!valid(key) || !supplied || !timingSafeEqual(Buffer.from(key), Buffer.from(supplied))) deny();
    const entries = [];
    for (const [id, g] of this.permits) {
      try {
        await this.check(g);
        entries.push({ account: g.account, xuid: id, until: g.until });
      } catch (error) {
        if (!(error instanceof ForbiddenException)) throw error;
        if (this.permits.get(id) === g) this.permits.delete(id);
      }
    }
    return { entries, issued: Date.now() };
  }
}
