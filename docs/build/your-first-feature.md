# Your first feature: Notes

One job: add a small "Notes" feature from nothing to a working page. You will touch every layer once: table, permission, API, audit, test, operation, page and menu.

It takes about 15 minutes. Every file is given in full. Every stage ends with what you should see.

> This tutorial was run from a clean copy of this repository, file by file, and the tests and the page worked. Paths are from the repository root. On Windows, run the commands in Git Bash or PowerShell.

## Before you start

[Set up](set-up.md) is done and the servers run:

```bash
node scripts/dev.mjs
```

Leave that terminal open. Open a second terminal for the commands below. You are signed in at <http://localhost:3001> as the first admin (the super admin: it may do everything except use the system tools, which are for the developer role).

The API rebuilds each time you save a file. Wait for `Found 0 errors. Watching for file changes.` in the `[api]` lines before you run a command that uses the build.

---

## Stage 1: the table

The entity says what a note is. The column helpers choose the right type for each database.

Create `api-boilerplate/src/notes/entities/note.entity.ts`:

```ts
import { Entity } from 'typeorm';
import { CreatedAtColumn, IdColumn, StringColumn, UuidColumn } from '../../database/columns.js';

@Entity('notes')
export class NoteEntity {
  @IdColumn()
  id: string;

  @StringColumn(120)
  title: string;

  @UuidColumn({ name: 'created_by_id' })
  createdById: string;

  @CreatedAtColumn()
  createdAt: Date;
}
```

Register it. In `api-boilerplate/src/database/typeorm-options.ts` add an import next to the others:

```ts
import { NoteEntity } from '../notes/entities/note.entity.js';
```

and add `NoteEntity,` to the `ENTITIES` list, after `AuditLogEntity,`:

```ts
  AuditLogEntity,
  NoteEntity,
  ...AUTH_STORE_ENTITIES,
```

**You should now see** `Found 0 errors` in the `[api]` lines. Nothing else changes yet.

## Stage 2: the migration (three databases)

The database does not change by itself. A migration does it, and each database has its own folder. Create these three files. They have the same name and class.

`api-boilerplate/src/database/migrations/postgres/1797300000000-Notes.ts`:

```ts
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Notes1797300000000 implements MigrationInterface {
  name = 'Notes1797300000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "notes" ("id" character varying(36) NOT NULL, "title" character varying(120) NOT NULL, "created_by_id" character varying(36) NOT NULL, "created_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_notes_id" PRIMARY KEY ("id"))`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "notes"`);
  }
}
```

`api-boilerplate/src/database/migrations/mysql/1797300000000-Notes.ts`:

```ts
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Notes1797300000000 implements MigrationInterface {
  name = 'Notes1797300000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE \`notes\` (\`id\` varchar(36) NOT NULL, \`title\` varchar(120) NOT NULL, \`created_by_id\` varchar(36) NOT NULL, \`created_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE \`notes\``);
  }
}
```

`api-boilerplate/src/database/migrations/mssql/1797300000000-Notes.ts`:

```ts
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Notes1797300000000 implements MigrationInterface {
  name = 'Notes1797300000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "notes" ("id" varchar(36) NOT NULL, "title" nvarchar(120) NOT NULL, "created_by_id" varchar(36) NOT NULL, "created_at" datetime2(3) NOT NULL CONSTRAINT "DF_notes_created_at" DEFAULT getdate(), CONSTRAINT "PK_notes_id" PRIMARY KEY ("id"))`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "notes"`);
  }
}
```

The number in the name (`1797300000000`) only has to be higher than the newest migration already in the folder. For a bigger table you can also let a tool write them: `npm run migration:generate -- AddNotes` in `api-boilerplate` writes all three, but needs the PostgreSQL, MySQL and SQL Server containers up.

Run it (wait for the API to finish rebuilding first):

```bash
cd api-boilerplate
npm run migration:run
```

**You should now see** `Applied: Notes1797300000000`. Run it again and it says `No pending migrations`.

## Stage 3: the permission

A permission is a short code, `resource:action`. Add two to `api-boilerplate/src/access-control/permissions.ts`, after the `'system:schedule'` line:

```ts
  'notes:read': 'View notes',
  'notes:create': 'Write notes',
```

A permission belongs to a resource, and a resource lists the fields a condition may use. In `api-boilerplate/src/access-control/attributes.ts`, add `notes` as the **last** entry of `RESOURCE_ATTRIBUTES`, after `'sso-clients'`:

```ts
  notes: {
    id: { type: 'uuid', column: 'id', label: 'Note ID', description: 'Note id' },
    createdById: { type: 'uuid', column: 'created_by_id', label: 'Written by', description: 'Id of the user who wrote the note' },
  },
```

`label` is the name people see when they make an access rule. Without it they see the field name split into words ("Created by ID").

**This is all the rule forms need.** The **Permissions** page, the role editor, the access policy form and the simulator read these two files through the API. Your permission and its fields appear there by themselves, with the right input for each type. You do not change the web app for that, and you do not run the seed. In production they appear once the new version of the API runs.

One existing test lists every resource in order. Add `'notes'` to the end of the list of resources in the test "describes every attribute" of `api-boilerplate/src/policies/policies.service.spec.ts`, so it ends `'sso-clients', 'notes']);`.

**You should now see** nothing new on screen yet. Run `npx vitest run src/access-control src/policies` in `api-boilerplate`: all pass.

## Stage 4: the API (controller, service, audit)

Create `api-boilerplate/src/notes/notes.schemas.ts`. It checks what comes in and describes what goes out:

```ts
import { z } from 'zod';
import { isoDate } from '../common/validation.js';

export const createNoteSchema = z
  .strictObject({
    title: z.string().trim().min(1).max(120),
  })
  .meta({ id: 'CreateNoteRequest' });
export type CreateNoteInput = z.infer<typeof createNoteSchema>;

export const noteSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    createdById: z.string(),
    createdAt: isoDate,
  })
  .meta({ id: 'Note' });
export type NoteResponse = z.infer<typeof noteSchema>;

export const noteListSchema = z.array(noteSchema).meta({ id: 'NoteList' });
```

Create `api-boilerplate/src/notes/notes.service.ts`. It does the work and writes the **audit entry in the same transaction**: if one fails, neither stays.

```ts
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { AccessControlService } from '../access-control/access-control.service.js';
import { change } from '../audit/audit-changes.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { newId } from '../database/columns.js';
import { NoteEntity } from './entities/note.entity.js';
import type { CreateNoteInput, NoteResponse } from './notes.schemas.js';

function toResponse(note: NoteEntity): NoteResponse {
  return { id: note.id, title: note.title, createdById: note.createdById, createdAt: note.createdAt.toISOString() };
}

@Injectable()
export class NotesService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: AccessControlService,
    private readonly audit: AuditService,
  ) {}

  /** The notes this person may read: a grant with a condition shows only the notes that match it. */
  async list(actor: AuthUser): Promise<NoteResponse[]> {
    const scope = await this.access.scope(actor, 'notes:read');
    const query = this.dataSource.getRepository(NoteEntity).createQueryBuilder('n');
    this.access.applyScope(query, 'n', 'notes', scope);
    const notes = await query.orderBy('n.createdAt', 'DESC').limit(100).getMany();
    return notes.map(toResponse);
  }

  async create(actor: AuthUser, input: CreateNoteInput): Promise<NoteResponse> {
    const id = newId();
    await this.access.enforce(actor, 'notes:create', { id, createdById: actor.id });

    // The note and its audit entry are saved together: if one fails, neither stays.
    return this.dataSource.transaction(async (manager) => {
      await manager.getRepository(NoteEntity).insert({ id, title: input.title, createdById: actor.id });
      await this.audit.record(
        {
          action: 'notes:create',
          outcome: 'success',
          actorId: actor.id,
          resourceType: 'notes',
          resourceId: id,
          targetLabel: input.title,
          changes: { title: change(null, input.title) },
        },
        manager,
      );
      return toResponse(await manager.getRepository(NoteEntity).findOneByOrFail({ id }));
    });
  }
}
```

Create `api-boilerplate/src/notes/notes.controller.ts`. Each route names its permission. A route without one is denied.

```ts
import { Body, Controller, Get, Post } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../access-control/access.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiCommonErrors } from '../common/http/error-response.js';
import { createNoteSchema, noteListSchema, noteSchema, type CreateNoteInput } from './notes.schemas.js';
import { NotesService } from './notes.service.js';

@ApiTags('Notes')
@ApiCommonErrors()
@Controller('notes')
export class NotesController {
  constructor(private readonly notes: NotesService) {}

  @Get()
  @RequirePermission('notes:read')
  @ApiOperation({ summary: 'List notes' })
  @ApiOkResponse({ standardSchema: noteListSchema })
  list(@CurrentUser() actor: AuthUser) {
    return this.notes.list(actor);
  }

  @Post()
  @RequirePermission('notes:create')
  @ApiOperation({ summary: 'Write a note' })
  @ApiCreatedResponse({ standardSchema: noteSchema })
  create(@CurrentUser() actor: AuthUser, @Body({ schema: createNoteSchema }) body: CreateNoteInput) {
    return this.notes.create(actor, body);
  }
}
```

Create `api-boilerplate/src/notes/notes.module.ts`:

```ts
import { Module } from '@nestjs/common';
import { NotesController } from './notes.controller.js';
import { NotesService } from './notes.service.js';

@Module({
  controllers: [NotesController],
  providers: [NotesService],
})
export class NotesModule {}
```

Add the module to `api-boilerplate/src/app.module.ts`: an import line after the `PoliciesModule` import, and `NotesModule,` after `RolesModule,` in the `imports` list.

```ts
import { NotesModule } from './notes/notes.module.js';
```

```ts
    RolesModule,
    NotesModule,
```

Last, make the audit entry show in the **Audit trail** page (changes in plain words). That page lists only actions that start with a known prefix. In `api-boilerplate/src/audit/audit-classes.ts` add `'notes:'` to the end of `TRAIL_ACTION_PREFIXES`:

```ts
export const TRAIL_ACTION_PREFIXES = ['users:', 'roles:', 'policies:', 'settings:', 'sso-clients:', 'system:', 'audit:', 'notes:'] as const;
```

And, so the entry reads "a Note" and not "notes", add a line to `TARGET_TYPES` in `api-boilerplate/src/audit/audit-labels.ts`, before `'sso-clients'`:

```ts
  notes: { label: 'Note', article: 'a' },
```

And so the entry says "wrote a note", add a line to `ACTION_WORDS` in `api-boilerplate/src/audit/audit-trail-view.ts`, after the `'users:delete'` line:

```ts
  'notes:create': w('notes', 'Note written', 'write a note', 'wrote a note'),
```

Now make the permission exist in the database. In `api-boilerplate`:

```bash
npm run seed
```

**You should now see** a `Permissions:` line. Open <http://localhost:3000/docs>: a **Notes** group with `GET /api/v1/notes` and `POST /api/v1/notes`. In the dashboard, **Permissions** lists `notes:read` and `notes:create`. Without a token the route refuses you:

```bash
curl -i http://localhost:3000/api/v1/notes
```

It answers `401`.

## Stage 5: the unit test

Create `api-boilerplate/src/notes/notes.service.spec.ts`. It needs no database.

```ts
import { ForbiddenException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { AccessControlService } from '../access-control/access-control.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import type { NoteEntity } from './entities/note.entity.js';
import { createNoteSchema } from './notes.schemas.js';
import { NotesService } from './notes.service.js';

const actor = { id: '0a0a0a0a-0000-4000-8000-000000000001', email: 'writer@example.com' } as AuthUser;

function setup(allowed = true) {
  const saved: NoteEntity[] = [];
  const manager = {
    getRepository: () => ({
      insert: async (row: Partial<NoteEntity>) => void saved.push({ ...row, createdAt: new Date(0) } as NoteEntity),
      findOneByOrFail: async () => saved[0]!,
    }),
  };
  const dataSource = { transaction: async (work: (m: unknown) => Promise<unknown>) => work(manager) };
  const access = {
    enforce: vi.fn(async () => {
      if (!allowed) throw new ForbiddenException();
    }),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const service = new NotesService(
    dataSource as unknown as DataSource,
    access as unknown as AccessControlService,
    audit as unknown as AuditService,
  );
  return { service, saved, access, audit, manager };
}

describe('NotesService.create', () => {
  it('saves the note and writes an audit entry in the same transaction', async () => {
    const { service, saved, audit, manager } = setup();

    const note = await service.create(actor, { title: 'Buy milk' });

    expect(note.title).toBe('Buy milk');
    expect(note.createdById).toBe(actor.id);
    expect(saved).toHaveLength(1);
    expect(audit.record).toHaveBeenCalledTimes(1);
    const [entry, usedManager] = audit.record.mock.calls[0] as unknown as [Record<string, unknown>, unknown];
    expect(entry).toMatchObject({
      action: 'notes:create',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'notes',
      targetLabel: 'Buy milk',
      changes: { title: { from: null, to: 'Buy milk' } },
    });
    expect(usedManager).toBe(manager);
  });

  it('saves nothing when the person is not allowed', async () => {
    const { service, saved, audit } = setup(false);

    await expect(service.create(actor, { title: 'Nope' })).rejects.toBeInstanceOf(ForbiddenException);

    expect(saved).toHaveLength(0);
    expect(audit.record).not.toHaveBeenCalled();
  });
});

describe('createNoteSchema', () => {
  it('trims the title', () => {
    expect(createNoteSchema.parse({ title: '  Hello  ' })).toEqual({ title: 'Hello' });
  });

  it.each([{ title: '' }, { title: '   ' }, { title: 'x'.repeat(121) }, { title: 'ok', extra: 1 }, {}])('rejects %j', (body) => {
    expect(createNoteSchema.safeParse(body).success).toBe(false);
  });
});
```

Run it, then the whole API suite:

```bash
cd api-boilerplate
npx vitest run src/notes
npm test
```

**You should now see** `Tests  8 passed` for the notes file, and all test files passing for `npm test`.

## Stage 6: the RPC operation (web server)

The browser never calls the API. It calls a named operation, and the web server makes the API call.

Add the type to the end of `web-boilerplate/shared/types/api.ts`:

```ts
/** A note, as the API returns it. */
export interface Note {
  id: string
  title: string
  createdById: string
  createdAt: string
}
```

In `web-boilerplate/shared/rpc/contract.ts` make four edits.

1. Add `Note` to the type import at the top of the file. The list ends with `ApprovalDecisionResult, InAppCode`; make it:

   ```ts
   ApprovalDecisionResult, InAppCode, Note
   ```

2. In `opSchemas`, after the `'permissions.list': empty,` line, add the input checks:

   ```ts
   'notes.list': empty,
   'notes.create': z.strictObject({ title: z.string().trim().min(1).max(120) }),
   ```

3. In `OpOutputs`, after `'permissions.list': Permission[]`, add the result types:

   ```ts
   'notes.list': Note[]
   'notes.create': Note
   ```

4. In `opAccess`, after `'permissions.list': 'permissions:read',`, add the permissions:

   ```ts
   'notes.list': 'notes:read',
   'notes.create': 'notes:create',
   ```

In `web-boilerplate/server/rpc/registry.ts`, after the `'permissions.list'` line, add the handlers. Each is one API call:

```ts
  'notes.list': ctx => ctx.api({ method: 'GET', path: `${V1}/notes` }),
  'notes.create': (ctx, input) => ctx.api({ method: 'POST', path: `${V1}/notes`, body: input }),
```

Two more places know the list of operations.

- The registry test needs a sample input for each operation. In `web-boilerplate/tests/unit/registry.test.ts`, after the `'permissions.list': {},` line add:

  ```ts
  'notes.list': {},
  'notes.create': { title: 'Buy milk' },
  ```

- The same test checks that each API call is in the API's published description (`web-boilerplate/shared/api/schema.d.ts`, made from a running API by `npm run api:types`). Your two new routes are not in it yet, so list them as not yet documented. In the same test file, change the line `const NOT_YET_IN_API_DOCUMENT = new Set<string>()` to:

  ```ts
  const NOT_YET_IN_API_DOCUMENT = new Set<string>(['GET /api/v1/notes', 'POST /api/v1/notes'])
  ```

  To get the real description later, run `npm run api:types` in `web-boilerplate` with the API running and `SYSTEM_CONSOLE_ENABLED=true` in `api-boilerplate/.env`. Without that setting the file loses the System console routes and eleven tests fail. Then empty the list.

Check, in `web-boilerplate`:

```bash
npx vitest run tests/unit
```

**You should now see** `Test Files  33 passed`.

## Stage 7: the page and the menu entry

Create `web-boilerplate/app/pages/notes.vue`. The file name is the address: `/notes`.

```vue
<script setup lang="ts">
definePageMeta({ permission: 'notes:read' })
useSeoMeta({ title: 'Notes' })

const { can } = usePermissions()
const rpc = useRpc()
const notify = useNotify()

const { data, error, refresh, loading, refreshing } = await useRpcData('notes.list')

const title = ref('')
const saving = ref(false)

async function add() {
  if (saving.value || !title.value.trim()) return
  saving.value = true
  try {
    await rpc.call('notes.create', { title: title.value })
    title.value = ''
    await refresh()
  } catch (err) {
    notify.error(err)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <PageShell id="notes" title="Notes">
    <form
      v-if="can('notes:create')"
      class="flex max-w-xl gap-2"
      @submit.prevent="add"
    >
      <UInput
        v-model="title"
        class="flex-1"
        placeholder="Write a note"
        :maxlength="120"
      />
      <UButton
        type="submit"
        label="Add note"
        icon="i-lucide-plus"
        :loading="saving"
      />
    </form>

    <DataRegion
      label="notes"
      :loading="loading"
      :refreshing="refreshing"
      :error="error"
      :empty="!data?.length"
      empty-icon="i-lucide-notebook-pen"
      empty-title="No notes yet"
      empty-text="Add the first one above."
      @retry="refresh()"
    >
      <ul class="flex max-w-xl flex-col gap-2">
        <li
          v-for="note in data ?? []"
          :key="note.id"
          class="rounded-lg border border-default p-3"
        >
          <p class="font-medium text-highlighted">
            {{ note.title }}
          </p>
          <p class="text-xs text-muted">
            {{ formatDate(note.createdAt) }}
          </p>
        </li>
      </ul>
    </DataRegion>
  </PageShell>
</template>
```

`definePageMeta({ permission })` hides the page from people without that permission. `can('notes:create')` hides the form. The API still checks both.

Add the menu entry in `web-boilerplate/app/layouts/default.vue`, after the `Permissions` line in the `links` list:

```ts
  { label: 'Notes', icon: 'i-lucide-notebook-pen', to: '/notes', permission: 'notes:read' },
```

**You should now see** a **Notes** entry in the left menu (reload the page if it is not there). Click it, type a note, press **Add note**. The note appears at once and is still there after you reload. Open **Audit > Audit trail**: "Super Admin wrote a note", with the title.

## Stage 8: check everything

```bash
cd api-boilerplate
npm test
npm run typecheck
cd ../web-boilerplate
npm test
npx eslint app/pages/notes.vue shared/rpc/contract.ts server/rpc/registry.ts
```

All should pass.

## Give the permission to other people

You are the super admin, so you already have it. For others: dashboard, **Roles**, open a role, and add `notes:read` and `notes:create`. **Add a limit** makes a grant count only sometimes. For example, choose **The record: Written by**, **is the same as the person's own…**, **Account**: that person then sees only their own notes, with no change to the code.

## What you used

| Layer | File |
| --- | --- |
| Table | `src/notes/entities/note.entity.ts`, three migrations |
| Permission | `src/access-control/permissions.ts`, `attributes.ts` |
| API | `src/notes/` (schemas, service, controller, module) |
| Audit | `audit.record(...)` in the service, `audit-classes.ts`, `audit-labels.ts`, `audit-trail-view.ts` |
| Test | `src/notes/notes.service.spec.ts` |
| Operation | `shared/rpc/contract.ts`, `server/rpc/registry.ts` |
| Page and menu | `app/pages/notes.vue`, `app/layouts/default.vue` |

## Remove it again

1. Undo the migration **first**, while its file still exists. In `api-boilerplate`: `npm run migration:revert`. You should see `Reverted the last migration`.
2. Stop `node scripts/dev.mjs` (Ctrl+C).
3. Delete the folder `api-boilerplate/src/notes/`, the three `1797300000000-Notes.ts` migration files, and `web-boilerplate/app/pages/notes.vue`.
4. Undo your edits in `typeorm-options.ts`, `permissions.ts`, `attributes.ts`, `policies.service.spec.ts`, `app.module.ts`, `audit-classes.ts`, `audit-labels.ts`, `audit-trail-view.ts`, `contract.ts`, `registry.ts`, `registry.test.ts`, `api.ts` and `default.vue`. In `registry.test.ts`, remove your two sample lines and the two entries of `NOT_YET_IN_API_DOCUMENT`. If you use Git, `git checkout -- <file>` does it for each file, and `git status` shows what is left.
5. Start `node scripts/dev.mjs` again. Starting it again rebuilds the API from nothing, so the compiled copy of the removed migration is gone too.

The two rows `notes:read` and `notes:create` stay in the `permissions` table. They are harmless; remove them from the table by hand if you want a clean database.
