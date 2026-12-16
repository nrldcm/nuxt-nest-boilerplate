import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PolicyEntity } from '../policies/entities/policy.entity.js';
import { AccessControlService } from './access-control.service.js';
import { AccessPolicy } from './access.policy.js';
import { PolicyStore } from './policy-store.service.js';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([PolicyEntity])],
  providers: [PolicyStore, AccessControlService, AccessPolicy],
  exports: [PolicyStore, AccessControlService],
})
export class AccessControlModule {}
