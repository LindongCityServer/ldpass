import { Global, Module } from '../../framework.js';
import { AdminApiTokenService } from './admin-api-token.service.js';
import { IpRegionService } from './ip-region.service.js';
import { ProviderAuthService } from './provider-auth.service.js';
import { SecretHashService } from './secret-hash.service.js';
import { SessionAuthService } from './session-auth.service.js';

@Global()
@Module({
  providers: [
    SecretHashService,
    SessionAuthService,
    AdminApiTokenService,
    ProviderAuthService,
    IpRegionService,
  ],
  exports: [
    SecretHashService,
    SessionAuthService,
    AdminApiTokenService,
    ProviderAuthService,
    IpRegionService,
  ],
})
export class AuthModule {}
