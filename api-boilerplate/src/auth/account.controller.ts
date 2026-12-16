import { Body, Controller, HttpCode, Post, UseFilters } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { ApiAcceptedResponse, ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import { ApiCommonErrors } from '../common/http/error-response.js';
import { currentRequest } from '../common/request-context.js';
import { env } from '../config/env.js';
import { Feature } from '../settings/feature.js';
import {
  acceptedSchema,
  forgotPasswordSchema,
  recoveryRequestSchema,
  resetPasswordWithTokenSchema,
  signupSchema,
  type SignupInput,
} from './account.schemas.js';
import { PasswordResetService } from './password-reset.service.js';
import { RateLimitedFilter } from './rate-limited.exception.js';
import { RecoveryService } from './recovery.service.js';
import { SignupService } from './signup.service.js';

const StrictThrottle = () =>
  Throttle({ default: { limit: () => env().AUTH_THROTTLE_LIMIT, ttl: () => env().THROTTLE_TTL_MS } });

const clientIp = () => currentRequest()?.ip ?? null;

@ApiTags('Auth')
@ApiCommonErrors()
@UseFilters(RateLimitedFilter)
@Controller('auth')
export class AccountController {
  constructor(
    private readonly signup: SignupService,
    private readonly passwordReset: PasswordResetService,
    private readonly recovery: RecoveryService,
  ) {}

  @Post('signup')
  @Public()
  @Feature('auth.signup')
  @HttpCode(202)
  @StrictThrottle()
  @ApiOperation({
    summary: 'Sign up; an admin approves the account',
    description:
      'Always 202 with the same body, whether or not the email is already registered; the outcome goes to the inbox. ' +
      'The account stays pending, with no roles, until an admin approves it.',
  })
  @ApiAcceptedResponse({ standardSchema: acceptedSchema })
  async signUp(@Body({ schema: signupSchema }) body: SignupInput) {
    await this.signup.signUp(body, clientIp());
    return { message: 'Check your email' };
  }

  @Post('password/forgot')
  @Public()
  @Feature('auth.password-reset')
  @HttpCode(202)
  @StrictThrottle()
  @ApiOperation({
    summary: 'Request a password reset link',
    description: 'Always 202. Limits: 3 per hour per email and 10 per hour per IP (429 with Retry-After).',
  })
  @ApiAcceptedResponse({ standardSchema: acceptedSchema })
  async forgot(@Body({ schema: forgotPasswordSchema }) body: z.infer<typeof forgotPasswordSchema>) {
    await this.passwordReset.forgot(body.email, clientIp());
    return { message: 'If the account exists, a reset link was sent' };
  }

  @Post('password/reset')
  @Public()
  @Feature('auth.password-reset')
  @HttpCode(204)
  @StrictThrottle()
  @ApiOperation({
    summary: 'Set a new password with a reset token',
    description: 'The token works once. Ends every session and invalidates other reset tokens.',
  })
  @ApiNoContentResponse({ description: 'Password changed' })
  async reset(@Body({ schema: resetPasswordWithTokenSchema }) body: z.infer<typeof resetPasswordWithTokenSchema>) {
    await this.passwordReset.reset(body.token, body.newPassword);
  }

  @Post('recovery/request')
  @Public()
  @Feature('auth.recovery')
  @HttpCode(202)
  @StrictThrottle()
  @ApiOperation({
    summary: 'Ask an admin to reset your MFA',
    description: 'Needs the mfaToken of a sign-in that passed the password. Emails the user and the admins who can decide.',
  })
  @ApiAcceptedResponse({ standardSchema: acceptedSchema })
  async requestRecovery(
    @Body({ schema: recoveryRequestSchema }) body: z.infer<typeof recoveryRequestSchema>,
  ) {
    await this.recovery.request(body.mfaToken, body.reason, clientIp());
    return { message: 'Your request was sent to an administrator' };
  }
}
