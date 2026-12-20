import { Module } from '../../framework.js';
import { AddPassTokensController } from './add-pass-tokens.controller.js';
import { AddPassTokensService } from './add-pass-tokens.service.js';
import { AdminActivityNotifierService } from './admin-activity-notifier.service.js';
import { AdminApiTokensController } from './admin-api-tokens.controller.js';
import { AdminApiTokensService } from './admin-api-tokens.service.js';
import { AdminDashboardController } from './admin-dashboard.controller.js';
import { AdminDashboardService } from './admin-dashboard.service.js';
import { AdminClientApplicationsController } from './admin-client-applications.controller.js';
import { AdminClientApplicationsService } from './admin-client-applications.service.js';
import { ProviderClientApplicationsController } from './provider-client-applications.controller.js';
import { AdminPassesController } from './admin-passes.controller.js';
import { AdminPassesService } from './admin-passes.service.js';
import { AdminProvidersController } from './admin-providers.controller.js';
import { AdminProvidersService } from './admin-providers.service.js';
import { AdminQqBindingsController } from './admin-qq-bindings.controller.js';
import { AdminQqBindingsService } from './admin-qq-bindings.service.js';
import { AdminUsersController } from './admin-users.controller.js';
import { AdminUsersService } from './admin-users.service.js';

@Module({
  controllers: [
    AdminDashboardController,
    AdminUsersController,
    AdminApiTokensController,
    AdminQqBindingsController,
    AddPassTokensController,
    AdminPassesController,
    AdminProvidersController,
    AdminClientApplicationsController,
    ProviderClientApplicationsController,
  ],
  providers: [
    AdminDashboardService,
    AdminUsersService,
    AdminApiTokensService,
    AdminActivityNotifierService,
    AdminQqBindingsService,
    AddPassTokensService,
    AdminPassesService,
    AdminProvidersService,
    AdminClientApplicationsService,
  ],
})
export class AdminModule {}
