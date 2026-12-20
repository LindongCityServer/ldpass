import { Body, Controller, Get, Header, HttpCode, Param, Post, Req } from '../../framework.js';
import { SessionAuthService } from '../../shared/auth/session-auth.service.js';
import type { ApiRequestLike } from '../../shared/auth/request-context.js';
import { AccessService } from './access.service.js';
import { AccessKeyStatusDto, CreateAccessKeyDto, IntrospectAccessKeyDto } from './dto.js';

@Controller('wallet/passes/:passId/access-keys')
export class AccessKeysController {
  constructor(private readonly access: AccessService, private readonly auth: SessionAuthService) {}

  @Get('') @Header('Cache-Control', 'private, no-store')
  async list(@Param('passId') passId: string, @Req() request: ApiRequestLike) {
    const user = await this.auth.requireActiveUser(request);
    return this.access.list(user.id, passId);
  }

  @Post('') @Header('Cache-Control', 'private, no-store')
  async create(@Param('passId') passId: string, @Body() dto: CreateAccessKeyDto, @Req() request: ApiRequestLike) {
    const user = await this.auth.requireActiveUser(request);
    return this.access.create(user.id, passId, dto);
  }

  @Post(':keyId/revoke') @Header('Cache-Control', 'private, no-store')
  async revoke(@Param('passId') passId: string, @Param('keyId') keyId: string, @Req() request: ApiRequestLike) {
    const user = await this.auth.requireActiveUser(request);
    return this.access.revoke(user.id, passId, keyId);
  }
}

@Controller('internal/access')
export class AccessInternalController {
  constructor(private readonly access: AccessService) {}

  @Post('introspect') @HttpCode(200) @Header('Cache-Control', 'no-store')
  async introspect(@Body() dto: IntrospectAccessKeyDto, @Req() request: ApiRequestLike) {
    this.access.requireInternal(request);
    return this.access.introspect(dto.token);
  }

  @Post('status') @HttpCode(200) @Header('Cache-Control', 'no-store')
  async status(@Body() dto: AccessKeyStatusDto, @Req() request: ApiRequestLike) {
    this.access.requireInternal(request);
    return this.access.status(dto.keyIds);
  }
}
