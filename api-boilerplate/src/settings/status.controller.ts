import { Controller, Get, Injectable, Req } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { CallerRoles } from '../schedule/caller-roles.js';
import { upcomingItemSchema } from '../schedule/schedule.schemas.js';
import { UpcomingService } from '../schedule/upcoming.service.js';
import { SettingsService } from './settings.service.js';

const CACHE_MS = 10_000;

export const statusSchema = z
  .object({
    maintenance: z.object({ active: z.boolean(), message: z.string().nullable(), endsAt: z.string().nullable() }),
    features: z.record(z.string(), z.object({ enabled: z.literal(false), message: z.string().nullable(), until: z.string().nullable() })),
    upcoming: z.array(upcomingItemSchema).describe('Planned activities within 72 hours that affect the caller, and the one in progress'),
  })
  .meta({ id: 'SystemStatus' });
export type SystemStatus = z.infer<typeof statusSchema>;
type BaseStatus = Omit<SystemStatus, 'upcoming'>;

@Injectable()
export class StatusService {
  private cached?: { at: number; version: number; body: BaseStatus };

  constructor(private readonly settings: SettingsService) {}

  async status(now = Date.now()): Promise<BaseStatus> {
    if (this.cached && this.cached.version === this.settings.version && now - this.cached.at < CACHE_MS) return this.cached.body;
    const version = this.settings.version;
    const [maintenance, disabled] = await Promise.all([this.settings.maintenance(new Date(now)), this.settings.disabledFeatures()]);
    const body: BaseStatus = {
      maintenance: { active: maintenance.active, message: maintenance.message, endsAt: maintenance.endsAt },
      features: Object.fromEntries(
        Object.entries(disabled).map(([key, entry]) => [key, { enabled: false as const, message: entry.message ?? null, until: entry.until ?? null }]),
      ),
    };
    this.cached = { at: now, version, body };
    return body;
  }
}

@ApiTags('Status')
@Controller('status')
export class StatusController {
  constructor(
    private readonly status: StatusService,
    private readonly upcoming: UpcomingService,
    private readonly callerRoles: CallerRoles,
  ) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'Maintenance state and disabled features',
    description:
      'Public, cached for 10 s. Lists only disabled features, with the message shown to users, and the planned activities of the next 72 hours in plain wording. A caller that sends an access token also sees what is meant for their roles.',
  })
  @ApiOkResponse({ standardSchema: statusSchema })
  async get(@Req() request: Request): Promise<SystemStatus> {
    const [status, roles] = await Promise.all([this.status.status(), this.callerRoles.of(request)]);
    return { ...status, upcoming: await this.upcoming.forRoles(roles) };
  }
}
