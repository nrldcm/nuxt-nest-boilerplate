import { applyDecorators, CanActivate, Injectable, SetMetadata, UseGuards, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiExtension, ApiServiceUnavailableResponse } from '@nestjs/swagger';
import { ApiException } from '../common/http/api-exception.js';
import { errorResponseSchema } from '../common/http/error-response.js';
import { SettingsService, type FeatureState } from './settings.service.js';

const FEATURE_METADATA = 'identity:feature';
const MAX_RETRY_AFTER_SECONDS = 7 * 24 * 3600;
export const DEFAULT_FEATURE_MESSAGE = 'This feature is temporarily unavailable.';

export class FeatureDisabledException extends ApiException {
  constructor(feature: string, state: Pick<FeatureState, 'message' | 'until'> = {}, now = Date.now()) {
    const headers: Record<string, string> = {};
    if (state.until) {
      const seconds = Math.ceil((new Date(state.until).getTime() - now) / 1000);
      if (seconds > 0) headers['Retry-After'] = String(Math.min(seconds, MAX_RETRY_AFTER_SECONDS));
    }
    const message = state.message || DEFAULT_FEATURE_MESSAGE;
    super(503, 'feature_disabled', message, { extra: { feature, ...(state.until ? { until: state.until } : {}) }, headers });
  }
}

/** Routes and controllers marked with `@Feature(key)` answer 503 `feature_disabled` while the switch is off. */
@Injectable()
export class FeatureGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly settings: SettingsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const keys = this.reflector.getAllAndMerge<string[]>(FEATURE_METADATA, [context.getHandler(), context.getClass()]);
    for (const key of new Set(keys ?? [])) {
      const state = await this.settings.featureState(key);
      if (!state.enabled) throw new FeatureDisabledException(key, state);
    }
    return true;
  }
}

export const Feature = (key: string) =>
  applyDecorators(
    SetMetadata(FEATURE_METADATA, [key]),
    UseGuards(FeatureGuard),
    ApiExtension('x-feature', key),
    ApiServiceUnavailableResponse({ description: `503 feature_disabled while the \`${key}\` switch is off`, standardSchema: errorResponseSchema }),
  );
