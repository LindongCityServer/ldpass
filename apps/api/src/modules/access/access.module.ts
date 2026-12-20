import { Module } from '../../framework.js';
import { AccessInternalController, AccessKeysController } from './access.controller.js';
import { AccessService } from './access.service.js';

@Module({ controllers: [AccessKeysController, AccessInternalController], providers: [AccessService] })
export class AccessModule {}
