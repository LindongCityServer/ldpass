import { Controller, Get, Header, Param, Post, Query, Req } from '../../framework.js';
import { SessionAuthService } from '../../shared/auth/session-auth.service.js';
import type { ApiRequestLike } from '../../shared/auth/request-context.js';
import { AdminQqBindingsService } from './admin-qq-bindings.service.js';
import type { AdminQqBindingsQueryDto } from './dto.js';

@Controller('admin/qq-bindings')
export class AdminQqBindingsController {
  constructor(
    private readonly adminQqBindingsService: AdminQqBindingsService,
    private readonly sessionAuth: SessionAuthService,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async listBindings(@Query() query: AdminQqBindingsQueryDto, @Req() request: ApiRequestLike) {
    await this.sessionAuth.requireAdmin(request);
    return this.adminQqBindingsService.list(query);
  }

  @Post('login/:bindingId/revoke')
  @Header('Cache-Control', 'no-store')
  async revokeLoginBinding(@Param('bindingId') bindingId: string, @Req() request: ApiRequestLike) {
    const admin = await this.sessionAuth.requireAdmin(request);
    return this.adminQqBindingsService.revokeLoginBinding(bindingId, admin);
  }

  @Post(':linkId/revoke')
  @Header('Cache-Control', 'no-store')
  async revokeBotLink(@Param('linkId') linkId: string, @Req() request: ApiRequestLike) {
    const admin = await this.sessionAuth.requireAdmin(request);
    return this.adminQqBindingsService.revokeBotLink(linkId, admin);
  }
}
