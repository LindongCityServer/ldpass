import { Body, Controller, Get, Header, HttpCode, Post, Query, Req } from '../../framework.js';
import type { ApiRequestLike } from '../../shared/auth/request-context.js';
import {
  ConfirmGroupQqLinkTokenDto,
  ConsumeQqLinkCodeDto,
  IssueQqLinkTokenDto,
  ResolveQqLinkQueryDto,
  UnlinkQqLinkDto,
} from './dto.js';
import { QqBotAuthService } from './qq-bot-auth.service.js';
import { QqLinksService } from './qq-links.service.js';
import { ConfirmQqQuickLinkDto, PrepareQqQuickLinkDto } from './qq-quick-links.dto.js';
import { QqQuickLinksService } from './qq-quick-links.service.js';

@Controller('internal/qq-link')
export class QqBotLinkController {
  constructor(
    private readonly qqLinksService: QqLinksService,
    private readonly qqBotAuth: QqBotAuthService,
    private readonly quickLinks: QqQuickLinksService,
  ) {}

  @Post('quick/prepare')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async prepareQuickLink(@Body() dto: PrepareQqQuickLinkDto, @Req() request: ApiRequestLike) {
    this.qqBotAuth.requireAuthorized(request);
    return this.quickLinks.prepare(dto);
  }

  @Post('quick/confirm')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async confirmQuickLink(@Body() dto: ConfirmQqQuickLinkDto, @Req() request: ApiRequestLike) {
    this.qqBotAuth.requireAuthorized(request);
    return this.quickLinks.confirm(dto);
  }

  @Post('consume')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async consumeCode(@Body() dto: ConsumeQqLinkCodeDto, @Req() request: ApiRequestLike) {
    this.qqBotAuth.requireAuthorized(request);

    return this.qqLinksService.consumeCode(dto);
  }

  @Get('resolve')
  @Header('Cache-Control', 'no-store')
  async resolveLink(@Query() query: ResolveQqLinkQueryDto, @Req() request: ApiRequestLike) {
    this.qqBotAuth.requireAuthorized(request);

    return this.qqLinksService.resolveLink(query);
  }

  @Post('unlink')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async unlink(@Body() dto: UnlinkQqLinkDto, @Req() request: ApiRequestLike) {
    this.qqBotAuth.requireAuthorized(request);

    return this.qqLinksService.unlinkByBot(dto);
  }

  @Post('token')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async issueToken(@Body() dto: IssueQqLinkTokenDto, @Req() request: ApiRequestLike) {
    this.qqBotAuth.requireAuthorized(request);

    return this.qqLinksService.issueToken(dto, request);
  }

  @Post('confirm-group')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async confirmGroup(@Body() dto: ConfirmGroupQqLinkTokenDto, @Req() request: ApiRequestLike) {
    this.qqBotAuth.requireAuthorized(request);

    return this.qqLinksService.confirmGroupToken(dto);
  }
}
