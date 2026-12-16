import { createHash, timingSafeEqual } from 'node:crypto';
import { Controller, Get, Global, Header, Headers, Module, NotFoundException, UnauthorizedException, VERSION_NEUTRAL } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Public } from '@nestjs/authentication';
import { ApiBearerAuth, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { errorResponseSchema } from '../common/http/error-response.js';
import type { Env } from '../config/env.js';
import { MetricsService } from './metrics.service.js';

export const METRICS_SECURITY_SCHEME = 'metrics';

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

@ApiTags('Metrics')
@Public()
@SkipThrottle()
@Controller({ path: 'metrics', version: VERSION_NEUTRAL })
export class MetricsController {
  private readonly available: boolean;
  private readonly token?: Buffer;

  constructor(
    private readonly metrics: MetricsService,
    config: ConfigService<Env, true>,
  ) {
    const token = config.get('METRICS_TOKEN', { infer: true });
    const production = config.get('NODE_ENV', { infer: true }) === 'production';
    this.token = token ? digest(token) : undefined;
    this.available = config.get('METRICS_ENABLED', { infer: true }) && (Boolean(token) || !production);
  }

  @Get()
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  @ApiBearerAuth(METRICS_SECURITY_SCHEME)
  @ApiOperation({
    summary: 'Prometheus metrics',
    description:
      'Scrape target for Prometheus / Grafana Agent. When `METRICS_TOKEN` is set, send it as a bearer token. ' +
      'Disabled in production unless a token is configured.',
  })
  @ApiOkResponse({ description: 'Prometheus text exposition format', content: { 'text/plain': { schema: { type: 'string' } } } })
  @ApiUnauthorizedResponse({ description: 'Missing or wrong metrics token', standardSchema: errorResponseSchema })
  @ApiNotFoundResponse({ description: 'Metrics are disabled', standardSchema: errorResponseSchema })
  scrape(@Headers('authorization') authorization?: string): string {
    if (!this.available) throw new NotFoundException();
    if (this.token) {
      const presented = /^Bearer (.+)$/i.exec(authorization ?? '')?.[1];
      if (!presented || !timingSafeEqual(digest(presented), this.token)) {
        throw new UnauthorizedException('A valid metrics token is required');
      }
    }
    return this.metrics.render();
  }
}

@Global()
@Module({
  controllers: [MetricsController],
  providers: [MetricsService],
  exports: [MetricsService],
})
export class MetricsModule {}
