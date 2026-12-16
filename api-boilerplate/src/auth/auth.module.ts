import { Global, Module } from '@nestjs/common';
import { AuthUserLoader } from './auth-user.loader.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuthProvider } from './jwt-auth.provider.js';
import { RoleCatalog } from './role-catalog.service.js';
import { TypeOrmAuthenticationStore } from './stores/typeorm-auth.store.js';

@Global()
@Module({
  controllers: [AuthController],
  providers: [TypeOrmAuthenticationStore, RoleCatalog, AuthUserLoader, JwtAuthProvider, AuthService],
  exports: [AuthUserLoader, RoleCatalog, AuthService],
})
export class AuthModule {}
