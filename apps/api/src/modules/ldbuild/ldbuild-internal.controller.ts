import { Controller, Get, Header, Req } from '../../framework.js';
import type { ApiRequestLike } from '../../shared/auth/request-context.js';
import { LdbuildSnapshotAuthService } from './ldbuild-snapshot-auth.service.js';
import { LdbuildService } from './ldbuild.service.js';

@Controller('internal/ldbuild')
export class LdbuildInternalController {
  constructor(
    private readonly ldbuildService: LdbuildService,
    private readonly snapshotAuth: LdbuildSnapshotAuthService,
  ) {}

  @Get('snapshot')
  @Header('Cache-Control', 'no-store')
  async snapshot(@Req() request: ApiRequestLike) {
    this.snapshotAuth.requireAuthorized(request);
    return this.ldbuildService.buildSnapshot();
  }
}
