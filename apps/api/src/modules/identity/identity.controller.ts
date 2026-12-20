import {
  Body,
  Controller,
  Delete,
  Get,
  Options,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '../../framework.js';
import { SessionAuthService } from '../../shared/auth/session-auth.service.js';
import { assertLocalDevAdminLoginAllowed } from '../../shared/auth/local-dev-admin.js';
import type { ApiRequestLike, ApiResponseLike } from '../../shared/auth/request-context.js';
import {
  AccountVerificationContextDto,
  AccountVerificationPinDto,
  AdminLoginDto,
  AdminTokenLoginDto,
  ChangePasswordDto,
  ClientSessionQueryDto,
  DeleteAccountDto,
  LoginRedirectQueryDto,
  LoginDto,
  RegisterReviewDto,
  RegisterServerStartDto,
  ResubmitReviewDto,
  SetPinDto,
  StartServerAccountRebindDto,
  UpdateAccountAvatarDto,
  UpdateAccountPreferencesDto,
} from './dto.js';
import {
  IdentityService,
  type LoginRedirectValidationResult,
  type LoginResult,
} from './identity.service.js';

@Controller('auth')
export class IdentityController {
  constructor(
    private readonly identityService: IdentityService,
    private readonly sessionAuth: SessionAuthService,
  ) {}

  @Post('register/review')
  async registerForAdminReview(@Body() dto: RegisterReviewDto, @Req() request: ApiRequestLike) {
    const result = await this.identityService.registerForAdminReview(dto, request);

    return {
      ...result,
      nextAction: 'wait_for_admin_review',
    };
  }

  @Post('register/server/start')
  async startServerRegistration(
    @Body() dto: RegisterServerStartDto,
    @Req() request: ApiRequestLike,
  ) {
    const result = await this.identityService.startServerRegistration(dto, request);

    return {
      ...result,
      nextAction: 'send_code_in_server_chat',
    };
  }

  @Post('register/server/:challengeId/check')
  async checkServerRegistration(
    @Param('challengeId') challengeId: string,
    @Req() request: ApiRequestLike,
    @Res({ passthrough: true }) response: ApiResponseLike,
  ) {
    const result = await this.identityService.checkServerRegistration(challengeId);
    if (result.status === 'verified' && result.sessionReady) {
      await this.sessionAuth.createSession(result.user.id, request, response);
    }

    return result;
  }

  @Get('login/redirect')
  async validateLoginRedirect(@Query() query: LoginRedirectQueryDto) {
    return this.identityService.validateLoginRedirect(query);
  }

  @Post('dev/local-admin/login')
  async loginAsLocalDevAdmin(
    @Req() request: ApiRequestLike,
    @Res({ passthrough: true }) response: ApiResponseLike,
  ) {
    assertLocalDevAdminLoginAllowed(request);
    const user = await this.identityService.resolveLocalDevAdmin();
    await this.sessionAuth.createSession(user.id, request, response);

    return {
      user,
      redirectTo: '/admin/users',
    };
  }

  @Post('admin/token-login')
  async loginWithAdminToken(
    @Body() dto: AdminTokenLoginDto,
    @Req() request: ApiRequestLike,
    @Res({ passthrough: true }) response: ApiResponseLike,
  ) {
    assertLocalDevAdminLoginAllowed(request);
    const result = await this.identityService.loginWithLocalAdminToken(dto, request);
    await this.sessionAuth.createSession(result.user.id, request, response);

    return {
      user: result.user,
      redirectTo: '/admin',
    };
  }

  @Post('login/client-session/current')
  async createCurrentClientSession(
    @Body() dto: LoginRedirectQueryDto,
    @Req() request: ApiRequestLike,
    @Res({ passthrough: true }) response: ApiResponseLike,
  ) {
    const session = await this.sessionAuth.requireActiveSession(request);
    const redirect = await this.identityService.validateLoginRedirect(dto);

    await this.sessionAuth.createClientApplicationSession(
      session.user.id,
      redirect.clientApplication.clientId,
      request,
      response,
      {
        localSessionPreserved: true,
        deliveryMode: dto.embedded ? 'embedded' : 'top_level',
      },
    );

    return {
      ok: true,
    };
  }

  @Options('client-session')
  async clientSessionPreflight(
    @Query() query: ClientSessionQueryDto,
    @Req() request: ApiRequestLike,
    @Res({ passthrough: true }) response: ApiResponseLike,
  ) {
    const access = await this.identityService.validateClientApplicationAccess(query, request);
    this.writeClientSessionCorsHeaders(response, access.allowedOrigin);

    return {
      ok: true,
    };
  }

  @Get('client-session')
  async clientSession(
    @Query() query: ClientSessionQueryDto,
    @Req() request: ApiRequestLike,
    @Res({ passthrough: true }) response: ApiResponseLike,
  ) {
    const access = await this.identityService.validateClientApplicationAccess(query, request);
    this.writeClientSessionCorsHeaders(response, access.allowedOrigin);
    const user = await this.sessionAuth.getClientApplicationUser(
      request,
      access.clientApplication.clientId,
    );

    return this.identityService.createClientSessionValidationResult(access, user);
  }

  @Post('login/device/:challengeId/check')
  async checkDeviceLoginVerification(
    @Param('challengeId') challengeId: string,
    @Body() dto: LoginDto,
    @Req() request: ApiRequestLike,
    @Res({ passthrough: true }) response: ApiResponseLike,
  ) {
    const redirect = await this.validateOptionalLoginRedirect(dto);
    const result = await this.identityService.checkDeviceLoginVerification(
      challengeId,
      dto,
      request,
    );
    await this.completeLoginSession(result, redirect, request, response, dto.embedded === true);

    return result;
  }

  @Post('login/device-approvals/:approvalId/check')
  async checkDeviceLoginApproval(
    @Param('approvalId') approvalId: string,
    @Body() dto: LoginDto,
    @Req() request: ApiRequestLike,
    @Res({ passthrough: true }) response: ApiResponseLike,
  ) {
    const redirect = await this.validateOptionalLoginRedirect(dto);
    const result = await this.identityService.checkDeviceLoginApproval(approvalId, dto, request);
    await this.completeLoginSession(result, redirect, request, response, dto.embedded === true);

    return result;
  }

  @Post('login')
  async login(
    @Body() dto: LoginDto,
    @Req() request: ApiRequestLike,
    @Res({ passthrough: true }) response: ApiResponseLike,
  ) {
    const redirect = await this.validateOptionalLoginRedirect(dto);
    const result = await this.identityService.login(dto, request);
    await this.completeLoginSession(result, redirect, request, response, dto.embedded === true);

    return result;
  }

  @Post('admin/login')
  async adminLogin(
    @Body() dto: AdminLoginDto,
    @Req() request: ApiRequestLike,
    @Res({ passthrough: true }) response: ApiResponseLike,
  ) {
    const result = await this.identityService.adminLogin(dto, request);
    await this.sessionAuth.createSession(result.user.id, request, response, result.device?.id);

    return result;
  }

  @Get('session')
  async session(@Req() request: ApiRequestLike) {
    return {
      user: await this.sessionAuth.getCurrentUser(request),
    };
  }

  @Post('logout')
  async logout(
    @Req() request: ApiRequestLike,
    @Res({ passthrough: true }) response: ApiResponseLike,
  ) {
    await this.sessionAuth.clearSession(request, response);

    return {
      ok: true,
    };
  }

  @Get('account/export')
  async exportAccount(@Req() request: ApiRequestLike): Promise<Response> {
    const user = await this.sessionAuth.requireUser(request);
    const data = await this.identityService.exportAccountData(user);
    const fileName = `ldpass-account-export-${new Date().toISOString().slice(0, 10)}.json`;

    return new Response(JSON.stringify(data, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  @Post('account/delete')
  async deleteAccount(
    @Body() dto: DeleteAccountDto,
    @Req() request: ApiRequestLike,
    @Res({ passthrough: true }) response: ApiResponseLike,
  ) {
    const user = await this.sessionAuth.requireUser(request);
    const result = await this.identityService.deleteOwnAccount(
      user,
      dto.password ?? '',
      dto.confirmUsername ?? '',
    );
    await this.sessionAuth.clearSession(request, response);

    return result;
  }

  @Post('account/review/resubmit')
  async resubmitReviewInfo(@Body() dto: ResubmitReviewDto, @Req() request: ApiRequestLike) {
    const user = await this.sessionAuth.requireUser(request);
    return this.identityService.resubmitReviewInfo(user, dto, request);
  }

  @Post('account/pin')
  async setPin(@Body() dto: SetPinDto, @Req() request: ApiRequestLike) {
    const user = await this.sessionAuth.requireActiveUser(request);
    return this.identityService.setPin(user, dto.password, dto.pin);
  }

  @Post('account/verification/pin')
  async verifyAccountWithPin(
    @Body() dto: AccountVerificationPinDto,
    @Req() request: ApiRequestLike,
  ) {
    const user = await this.sessionAuth.requireActiveUser(request);
    return this.identityService.verifyAccountWithPin(user, dto);
  }

  @Post('account/verification/server/start')
  async startAccountServerVerification(
    @Body() dto: AccountVerificationContextDto,
    @Req() request: ApiRequestLike,
  ) {
    const user = await this.sessionAuth.requireActiveUser(request);
    return this.identityService.startAccountServerVerification(user, dto);
  }

  @Post('account/verification/server/:challengeId/check')
  async checkAccountServerVerification(
    @Param('challengeId') challengeId: string,
    @Body() dto: AccountVerificationContextDto,
    @Req() request: ApiRequestLike,
  ) {
    const user = await this.sessionAuth.requireActiveUser(request);
    return this.identityService.checkAccountServerVerification(user, challengeId, dto);
  }

  @Post('account/password')
  async changePassword(@Body() dto: ChangePasswordDto, @Req() request: ApiRequestLike) {
    const user = await this.sessionAuth.requireActiveUser(request);
    return this.identityService.changePassword(user, dto.currentPassword ?? '', dto.nextPassword);
  }

  @Post('account/server-account/rebind/start')
  async startServerAccountRebind(
    @Body() dto: StartServerAccountRebindDto,
    @Req() request: ApiRequestLike,
  ) {
    const user = await this.sessionAuth.requireActiveUser(request);
    const result = await this.identityService.startServerAccountRebind(user, dto);

    return {
      ...result,
      nextAction: 'send_code_in_server_chat',
    };
  }

  @Post('account/server-account/rebind/:challengeId/check')
  async checkServerAccountRebind(
    @Param('challengeId') challengeId: string,
    @Req() request: ApiRequestLike,
  ) {
    const session = await this.sessionAuth.requireActiveSession(request);
    return this.identityService.checkServerAccountRebind(
      session.user,
      challengeId,
      session.sessionId,
      session.deviceId,
    );
  }

  @Post('account/preferences')
  async updateAccountPreferences(
    @Body() dto: UpdateAccountPreferencesDto,
    @Req() request: ApiRequestLike,
  ) {
    const user = await this.sessionAuth.requireActiveUser(request);
    return this.identityService.updateAccountPreferences(user, dto);
  }

  @Post('account/avatar')
  async updateAccountAvatar(@Body() dto: UpdateAccountAvatarDto, @Req() request: ApiRequestLike) {
    const user = await this.sessionAuth.requireActiveUser(request);
    return this.identityService.updateAccountAvatar(user, dto);
  }

  @Get('account/devices')
  async listDevices(@Req() request: ApiRequestLike) {
    const user = await this.sessionAuth.requireActiveUser(request);
    return this.identityService.listDevices(user);
  }

  @Get('account/device-login-approvals')
  async listDeviceLoginApprovals(@Req() request: ApiRequestLike) {
    const user = await this.sessionAuth.requireActiveUser(request);
    return this.identityService.listDeviceLoginApprovals(user);
  }

  @Post('account/device-login-approvals/:approvalId/approve')
  async approveDeviceLoginApproval(
    @Param('approvalId') approvalId: string,
    @Req() request: ApiRequestLike,
  ) {
    const user = await this.sessionAuth.requireActiveUser(request);
    return this.identityService.approveDeviceLoginApproval(user, approvalId);
  }

  @Post('account/device-login-approvals/:approvalId/reject')
  async rejectDeviceLoginApproval(
    @Param('approvalId') approvalId: string,
    @Req() request: ApiRequestLike,
  ) {
    const user = await this.sessionAuth.requireActiveUser(request);
    return this.identityService.rejectDeviceLoginApproval(user, approvalId);
  }

  @Post('account/devices/:deviceId/revoke')
  async revokeDevice(@Param('deviceId') deviceId: string, @Req() request: ApiRequestLike) {
    const user = await this.sessionAuth.requireActiveUser(request);
    return this.identityService.revokeDevice(user, deviceId);
  }

  @Delete('account/devices/:deviceId')
  async deleteDevice(@Param('deviceId') deviceId: string, @Req() request: ApiRequestLike) {
    const user = await this.sessionAuth.requireActiveUser(request);
    return this.identityService.deleteDevice(user, deviceId);
  }

  private writeClientSessionCorsHeaders(
    response: ApiResponseLike,
    allowedOrigin: string | null,
  ): void {
    response.setHeader('Vary', 'Origin');

    if (!allowedOrigin) {
      return;
    }

    response.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    response.setHeader('Access-Control-Allow-Credentials', 'true');
    response.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }

  private async completeLoginSession(
    result: LoginResult,
    redirect: LoginRedirectValidationResult | null,
    request: ApiRequestLike,
    response: ApiResponseLike,
    embedded: boolean,
  ): Promise<void> {
    if (result.nextAction !== 'authenticated' && result.nextAction !== 'account_status') {
      return;
    }

    if (!redirect) {
      await this.sessionAuth.createSession(result.user.id, request, response, result.device?.id, {
        deliveryMode: embedded ? 'embedded' : 'top_level',
      });
      return;
    }

    const localSession = await this.sessionAuth.getCurrentSession(request);

    if (!localSession) {
      await this.sessionAuth.createSession(result.user.id, request, response, result.device?.id, {
        deliveryMode: embedded ? 'embedded' : 'top_level',
      });
    }

    await this.sessionAuth.createClientApplicationSession(
      result.user.id,
      redirect.clientApplication.clientId,
      request,
      response,
      {
        localSessionPreserved: Boolean(localSession),
        deliveryMode: embedded ? 'embedded' : 'top_level',
      },
    );
  }

  private async validateOptionalLoginRedirect(
    dto: LoginDto,
  ): Promise<LoginRedirectValidationResult | null> {
    const hasExternalRedirect = Boolean(dto.client_id?.trim() || dto.redirect_uri?.trim());
    return hasExternalRedirect ? this.identityService.validateLoginRedirect(dto) : null;
  }
}
