import { Body, Controller, Delete, Get, Param, Post, Query, Req } from '../../framework.js';
import { SessionAuthService } from '../../shared/auth/session-auth.service.js';
import type { ApiRequestLike } from '../../shared/auth/request-context.js';
import { AdminApiTokensService } from './admin-api-tokens.service.js';
import { AdminApiTokensQueryDto, CreateAdminApiTokenDto } from './dto.js';

@Controller('admin/api-tokens')
export class AdminApiTokensController {
  constructor(
    private readonly adminApiTokensService: AdminApiTokensService,
    private readonly sessionAuth: SessionAuthService,
  ) {}

  @Get()
  async listTokens(@Query() query: AdminApiTokensQueryDto, @Req() request: ApiRequestLike) {
    const admin = await this.sessionAuth.requireAdmin(request);
    return this.adminApiTokensService.listTokens(admin, query);
  }

  @Post()
  async createToken(@Body() dto: CreateAdminApiTokenDto, @Req() request: ApiRequestLike) {
    const admin = await this.sessionAuth.requireAdmin(request);
    return this.adminApiTokensService.createToken(admin, dto);
  }

  @Delete(':tokenId')
  async revokeToken(@Param('tokenId') tokenId: string, @Req() request: ApiRequestLike) {
    const admin = await this.sessionAuth.requireAdmin(request);
    return this.adminApiTokensService.revokeToken(admin, tokenId);
  }
}
