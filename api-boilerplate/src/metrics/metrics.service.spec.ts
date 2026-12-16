import { MetricsService } from './metrics.service.js';

const SAMPLE_LINE = /^[a-zA-Z_:][a-zA-Z0-9_:]*(\{([a-zA-Z_][a-zA-Z0-9_]*="([^"\\\n]|\\["\\n])*",?)*\})? -?[0-9.e+-]+$/;

function samples(text: string, name: string): string[] {
  return text.split('\n').filter((line) => line.startsWith(`${name}{`) || line.startsWith(`${name} `));
}

function value(text: string, line: string): number {
  const found = text.split('\n').find((l) => l.startsWith(`${line} `));
  if (!found) throw new Error(`missing ${line}`);
  return Number(found.slice(line.length + 1));
}

describe('MetricsService', () => {
  let metrics: MetricsService;
  beforeEach(() => (metrics = new MetricsService()));
  afterEach(() => metrics.onModuleDestroy());

  it('renders valid Prometheus text exposition', () => {
    metrics.observeRequest('GET', '/api/v1/users', 200, 0.02);
    metrics.observeRequest('POST', '/api/v1/auth/login', 401, 0.3);
    metrics.countDroppedAuditLogs(2);
    const text = metrics.render();
    expect(text.endsWith('\n')).toBe(true);
    for (const line of text.trimEnd().split('\n')) {
      if (line.startsWith('# HELP ') || line.startsWith('# TYPE ')) continue;
      expect(line).toMatch(SAMPLE_LINE);
    }
    for (const [name, type] of [
      ['http_requests_total', 'counter'],
      ['http_request_duration_seconds', 'histogram'],
      ['audit_log_dropped_total', 'counter'],
      ['process_cpu_seconds_total', 'counter'],
      ['process_resident_memory_bytes', 'gauge'],
      ['nodejs_heap_used_bytes', 'gauge'],
      ['nodejs_heap_total_bytes', 'gauge'],
      ['process_start_time_seconds', 'gauge'],
      ['nodejs_eventloop_lag_p99_seconds', 'gauge'],
      ['nodejs_version_info', 'gauge'],
    ]) {
      expect(text).toContain(`# TYPE ${name} ${type}\n`);
      expect(text).toContain(`# HELP ${name} `);
    }
  });

  it('counts requests per method, route and status', () => {
    metrics.observeRequest('GET', '/api/v1/users', 200, 0.01);
    metrics.observeRequest('GET', '/api/v1/users', 200, 0.01);
    metrics.observeRequest('GET', '/api/v1/users', 500, 0.01);
    const text = metrics.render();
    expect(value(text, 'http_requests_total{method="GET",route="/api/v1/users",status="200"}')).toBe(2);
    expect(value(text, 'http_requests_total{method="GET",route="/api/v1/users",status="500"}')).toBe(1);
  });

  it('keeps cumulative histogram buckets, sum and count', () => {
    for (const seconds of [0.003, 0.03, 0.3, 3, 30]) metrics.observeRequest('GET', '/r', 200, seconds);
    const text = metrics.render();
    const bucket = (le: string) => value(text, `http_request_duration_seconds_bucket{method="GET",route="/r",le="${le}"}`);
    expect(['0.005', '0.01', '0.025', '0.05', '0.1', '0.25', '0.5', '1', '2.5', '5', '10', '+Inf'].map(bucket)).toEqual([
      1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 5,
    ]);
    expect(value(text, 'http_request_duration_seconds_count{method="GET",route="/r"}')).toBe(5);
    expect(value(text, 'http_request_duration_seconds_sum{method="GET",route="/r"}')).toBeCloseTo(33.333);
  });

  it('counts a value equal to a bucket bound in that bucket', () => {
    metrics.observeRequest('GET', '/r', 200, 0.1);
    expect(value(metrics.render(), 'http_request_duration_seconds_bucket{method="GET",route="/r",le="0.1"}')).toBe(1);
  });

  it('escapes label values', () => {
    metrics.observeRequest('GET', 'a"b\\c\nd', 200, 0.01);
    expect(metrics.render()).toContain('route="a\\"b\\\\c\\nd"');
  });

  it('caps the number of series and keeps counting existing ones', () => {
    for (let i = 0; i < 2_100; i++) metrics.observeRequest('GET', `/r${i}`, 200, 0.01);
    metrics.observeRequest('GET', '/r0', 200, 0.01);
    const text = metrics.render();
    expect(samples(text, 'http_requests_total')).toHaveLength(2_000);
    expect(samples(text, 'http_request_duration_seconds_count')).toHaveLength(2_000);
    expect(text).not.toContain('route="/r2000"');
    expect(value(text, 'http_requests_total{method="GET",route="/r0",status="200"}')).toBe(2);
  });

  it('accumulates dropped audit log rows', () => {
    expect(value(metrics.render(), 'audit_log_dropped_total')).toBe(0);
    metrics.countDroppedAuditLogs(3);
    metrics.countDroppedAuditLogs(4);
    expect(value(metrics.render(), 'audit_log_dropped_total')).toBe(7);
  });

  it('reports process metrics', () => {
    const text = metrics.render();
    expect(value(text, 'process_resident_memory_bytes')).toBeGreaterThan(0);
    expect(value(text, 'nodejs_heap_used_bytes')).toBeGreaterThan(0);
    expect(value(text, 'process_start_time_seconds')).toBeLessThanOrEqual(Date.now() / 1000);
    expect(value(text, 'process_cpu_seconds_total')).toBeGreaterThan(0);
    expect(text).toContain(`nodejs_version_info{version="${process.version}"} 1`);
    expect(value(text, 'nodejs_eventloop_lag_p99_seconds')).toBeGreaterThanOrEqual(0);
  });
});
