import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { MetricsController } from './metrics.controller.js';
import type { MetricsService } from './metrics.service.js';

const TOKEN = 'scrape-token-0123456789';

function controller(values: { NODE_ENV?: string; METRICS_ENABLED?: boolean; METRICS_TOKEN?: string }) {
  const settings = { NODE_ENV: 'development', METRICS_ENABLED: true, ...values };
  const config = { get: (key: keyof typeof settings) => settings[key] } as unknown as ConfigService<Env, true>;
  const metrics = { render: vi.fn(() => '# metrics\n') };
  return { controller: new MetricsController(metrics as unknown as MetricsService, config), metrics };
}

describe('MetricsController', () => {
  it('serves metrics without a token outside production', () => {
    const { controller: c, metrics } = controller({});
    expect(c.scrape()).toBe('# metrics\n');
    expect(c.scrape('Bearer anything')).toBe('# metrics\n');
    expect(metrics.render).toHaveBeenCalledTimes(2);
  });

  it('answers 404 when disabled', () => {
    expect(() => controller({ METRICS_ENABLED: false }).controller.scrape()).toThrow(NotFoundException);
    expect(() => controller({ METRICS_ENABLED: false, METRICS_TOKEN: TOKEN }).controller.scrape(`Bearer ${TOKEN}`)).toThrow(NotFoundException);
  });

  it('answers 404 in production without a token', () => {
    expect(() => controller({ NODE_ENV: 'production' }).controller.scrape()).toThrow(NotFoundException);
  });

  it('requires the token when one is configured', () => {
    const { controller: c, metrics } = controller({ NODE_ENV: 'production', METRICS_TOKEN: TOKEN });
    for (const header of [undefined, '', TOKEN, `Bearer ${TOKEN}x`, `Bearer ${TOKEN.slice(1)}`, `Basic ${TOKEN}`, 'Bearer ']) {
      expect(() => c.scrape(header)).toThrow(UnauthorizedException);
    }
    expect(metrics.render).not.toHaveBeenCalled();
    expect(c.scrape(`Bearer ${TOKEN}`)).toBe('# metrics\n');
    expect(c.scrape(`bearer ${TOKEN}`)).toBe('# metrics\n');
  });
});
