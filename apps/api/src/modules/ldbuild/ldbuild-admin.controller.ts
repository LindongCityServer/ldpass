import { Body, Controller, Delete, Get, Param, Put, Query, Req } from '../../framework.js';
import { SessionAuthService } from '../../shared/auth/session-auth.service.js';
import type { ApiRequestLike } from '../../shared/auth/request-context.js';
import { AdminLdbuildGrantsQueryDto, UpdateLdbuildGrantDto } from './ldbuild.dto.js';
import { LdbuildService } from './ldbuild.service.js';

@Controller('admin/ldbuild')
export class LdbuildAdminController {
  constructor(
    private readonly ldbuildService: LdbuildService,
    private readonly sessionAuth: SessionAuthService,
  ) {}

  @Get('grants')
  async listGrants(@Query() query: AdminLdbuildGrantsQueryDto, @Req() request: ApiRequestLike) {
    await this.sessionAuth.requireAdmin(request);
    return this.ldbuildService.listGrants(query);
  }

  @Put('grants/:userId')
  async upsertGrant(
    @Param('userId') userId: string,
    @Body() dto: UpdateLdbuildGrantDto,
    @Req() request: ApiRequestLike,
  ) {
    const admin = await this.sessionAuth.requireAdmin(request);
    return { item: await this.ldbuildService.upsertGrant(admin, userId, dto) };
  }

  @Delete('grants/:userId')
  async suspendGrant(@Param('userId') userId: string, @Req() request: ApiRequestLike) {
    const admin = await this.sessionAuth.requireAdmin(request);
    return { item: await this.ldbuildService.suspendGrant(admin, userId) };
  }
}
