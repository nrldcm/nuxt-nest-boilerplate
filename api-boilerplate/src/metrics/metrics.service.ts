import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { monitorEventLoopDelay } from 'node:perf_hooks';

const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const MAX_SERIES = 2_000;

export interface NotificationQueueStats {
  waiting: number;
  active: number;
  delayed: number;
  /** Jobs the queue gave up on plus messages that failed in the last 24 hours. */
  failed: number;
  oldestWaitingSeconds: number;
}

interface Histogram {
  buckets: number[];
  sum: number;
  count: number;
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function labels(pairs: Record<string, string>): string {
  const body = Object.entries(pairs)
    .map(([key, value]) => `${key}="${escapeLabel(value)}"`)
    .join(',');
  return body ? `{${body}}` : '';
}

/** Prometheus metrics in the text exposition format, without third-party dependencies. */
@Injectable()
export class MetricsService implements OnModuleDestroy {
  private readonly requests = new Map<string, { labels: Record<string, string>; value: number }>();
  private readonly durations = new Map<string, { labels: Record<string, string>; histogram: Histogram }>();
  private readonly eventLoop: ReturnType<typeof monitorEventLoopDelay>;
  private droppedAuditLogs = 0;
  private queueStats: NotificationQueueStats | null = null;

  constructor() {
    this.eventLoop = monitorEventLoopDelay({ resolution: 20 });
    this.eventLoop.enable();
  }

  onModuleDestroy(): void {
    this.eventLoop.disable();
  }

  observeRequest(method: string, route: string, status: number, seconds: number): void {
    const requestLabels = { method, route, status: String(status) };
    const requestKey = `${method} ${route} ${status}`;
    const counter = this.requests.get(requestKey);
    if (counter) counter.value += 1;
    else if (this.requests.size < MAX_SERIES) this.requests.set(requestKey, { labels: requestLabels, value: 1 });

    const durationKey = `${method} ${route}`;
    let entry = this.durations.get(durationKey);
    if (!entry) {
      if (this.durations.size >= MAX_SERIES) return;
      entry = { labels: { method, route }, histogram: { buckets: DURATION_BUCKETS.map(() => 0), sum: 0, count: 0 } };
      this.durations.set(durationKey, entry);
    }
    const { histogram } = entry;
    histogram.sum += seconds;
    histogram.count += 1;
    DURATION_BUCKETS.forEach((bound, index) => {
      if (seconds <= bound) histogram.buckets[index] += 1;
    });
  }

  countDroppedAuditLogs(count: number): void {
    this.droppedAuditLogs += count;
  }

  /** Set every few seconds by the notification service; null (Redis not configured or not answering) leaves the lines out. */
  setNotificationQueue(stats: NotificationQueueStats | null): void {
    this.queueStats = stats;
  }

  render(): string {
    const lines: string[] = [];
    const metric = (name: string, type: string, help: string) => lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);

    metric('http_requests_total', 'counter', 'HTTP requests answered, by method, route pattern and status code.');
    for (const { labels: l, value } of this.requests.values()) lines.push(`http_requests_total${labels(l)} ${value}`);

    metric('http_request_duration_seconds', 'histogram', 'HTTP request duration in seconds, by method and route pattern.');
    for (const { labels: l, histogram } of this.durations.values()) {
      DURATION_BUCKETS.forEach((bound, index) => {
        lines.push(`http_request_duration_seconds_bucket${labels({ ...l, le: String(bound) })} ${histogram.buckets[index]}`);
      });
      lines.push(`http_request_duration_seconds_bucket${labels({ ...l, le: '+Inf' })} ${histogram.count}`);
      lines.push(`http_request_duration_seconds_sum${labels(l)} ${histogram.sum}`);
      lines.push(`http_request_duration_seconds_count${labels(l)} ${histogram.count}`);
    }

    metric('audit_log_dropped_total', 'counter', 'HTTP audit log rows that could not be stored.');
    lines.push(`audit_log_dropped_total ${this.droppedAuditLogs}`);

    if (this.queueStats) {
      metric('notification_queue_jobs', 'gauge', 'Email and text jobs in the Redis queue, by state.');
      for (const state of ['waiting', 'active', 'delayed', 'failed'] as const) lines.push(`notification_queue_jobs${labels({ state })} ${this.queueStats[state]}`);
      metric('notification_queue_oldest_waiting_seconds', 'gauge', 'Age of the oldest message that is not delivered yet, from the outbox table.');
      lines.push(`notification_queue_oldest_waiting_seconds ${this.queueStats.oldestWaitingSeconds}`);
    }

    const memory = process.memoryUsage();
    const cpu = process.cpuUsage();
    metric('process_cpu_seconds_total', 'counter', 'User and system CPU time spent, in seconds.');
    lines.push(`process_cpu_seconds_total ${(cpu.user + cpu.system) / 1e6}`);
    metric('process_resident_memory_bytes', 'gauge', 'Resident memory size in bytes.');
    lines.push(`process_resident_memory_bytes ${memory.rss}`);
    metric('nodejs_heap_used_bytes', 'gauge', 'V8 heap used, in bytes.');
    lines.push(`nodejs_heap_used_bytes ${memory.heapUsed}`);
    metric('nodejs_heap_total_bytes', 'gauge', 'V8 heap allocated, in bytes.');
    lines.push(`nodejs_heap_total_bytes ${memory.heapTotal}`);
    metric('process_start_time_seconds', 'gauge', 'Process start time since the Unix epoch, in seconds.');
    lines.push(`process_start_time_seconds ${Math.round(Date.now() / 1000 - process.uptime())}`);
    metric('nodejs_eventloop_lag_p99_seconds', 'gauge', 'Event loop delay, 99th percentile, in seconds.');
    lines.push(`nodejs_eventloop_lag_p99_seconds ${this.eventLoop.percentile(99) / 1e9}`);
    metric('nodejs_version_info', 'gauge', 'Node.js version.');
    lines.push(`nodejs_version_info${labels({ version: process.version })} 1`);

    return `${lines.join('\n')}\n`;
  }
}
