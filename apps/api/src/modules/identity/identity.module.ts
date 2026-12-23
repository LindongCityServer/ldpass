import { LindongController } from './lindong.controller.js';
import { Module } from '../../framework.js';
import { BdslmModule } from '../bdslm/bdslm.module.js';
import { IdentityController } from './identity.controller.js';
import { IdentityService } from './identity.service.js';

@Module({
  imports: [BdslmModule],
  controllers: [IdentityController, LindongController],
  providers: [IdentityService],
  exports: [IdentityService],
})
export class IdentityModule {}
