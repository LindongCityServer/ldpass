import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Req } from '../../framework.js';
import { SessionAuthService } from '../../shared/auth/session-auth.service.js';
import type { ApiRequestLike } from '../../shared/auth/request-context.js';
import { CreateLdbuildTokenDto } from './ldbuild.dto.js';
import { LdbuildService } from './ldbuild.service.js';

@Controller('account/ldbuild')
export class LdbuildAccountController {
  constructor(
    private readonly ldbuildService: LdbuildService,
    private readonly sessionAuth: SessionAuthService,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async overview(@Req() request: ApiRequestLike) {
    const user = await this.sessionAuth.requireUser(request);
    return this.ldbuildService.getAccountOverview(user);
  }

  @Post('tokens')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async createToken(@Body() dto: CreateLdbuildTokenDto, @Req() request: ApiRequestLike) {
    const user = await this.sessionAuth.requireActiveUser(request);
    return this.ldbuildService.createToken(user, dto.name);
  }

  @Delete('tokens/:tokenId')
  @Header('Cache-Control', 'no-store')
  async revokeToken(@Param('tokenId') tokenId: string, @Req() request: ApiRequestLike) {
    const user = await this.sessionAuth.requireUser(request);
    return { item: await this.ldbuildService.revokeToken(user, tokenId) };
  }
}
