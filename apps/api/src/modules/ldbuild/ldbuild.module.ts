import { Module } from '../../framework.js';
import { LdbuildAccountController } from './ldbuild-account.controller.js';
import { LdbuildAdminController } from './ldbuild-admin.controller.js';
import { LdbuildInternalController } from './ldbuild-internal.controller.js';
import { LdbuildSnapshotAuthService } from './ldbuild-snapshot-auth.service.js';
import { LdbuildService } from './ldbuild.service.js';

@Module({
  controllers: [LdbuildAdminController, LdbuildAccountController, LdbuildInternalController],
  providers: [LdbuildService, LdbuildSnapshotAuthService],
  exports: [LdbuildService],
})
export class LdbuildModule {}
