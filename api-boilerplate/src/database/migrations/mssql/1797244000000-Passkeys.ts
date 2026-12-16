import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Passkeys1797244000000 implements MigrationInterface {
  name = 'Passkeys1797244000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "passkeys" ("id" varchar(36) NOT NULL, "user_id" varchar(36) NOT NULL, "credential_id" nvarchar(512) NOT NULL, "user_handle" nvarchar(64) NOT NULL, "public_key" nvarchar(MAX) NOT NULL, "counter" bigint NOT NULL CONSTRAINT "DF_130e5dec47ddb8a3848680121a8" DEFAULT 0, "transports" nvarchar(100), "device_type" nvarchar(20) NOT NULL, "backed_up" bit NOT NULL CONSTRAINT "DF_fa13c33017e910beeaed5ed4843" DEFAULT 0, "name" nvarchar(60) NOT NULL, "created_at" datetime2(3) NOT NULL, "last_used_at" datetime2(3), CONSTRAINT "PK_db928e6fd79e7098911268a74c3" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "ix_passkeys_user_id" ON "passkeys" ("user_id") `);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_passkeys_credential_id" ON "passkeys" ("credential_id") `);
    await queryRunner.query(`CREATE TABLE "passkey_challenges" ("id" varchar(36) NOT NULL, "purpose" nvarchar(10) NOT NULL, "binding" nvarchar(64) NOT NULL, "user_id" varchar(36), "challenge" nvarchar(128) NOT NULL, "user_handle" nvarchar(64), "created_at" datetime2(3) NOT NULL, "expires_at" datetime2(3) NOT NULL, CONSTRAINT "PK_6e53152b7ac3d0c599f2cffdd7e" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "ix_passkey_challenges_expires_at" ON "passkey_challenges" ("expires_at") `);
    await queryRunner.query(`CREATE INDEX "ix_passkey_challenges_binding" ON "passkey_challenges" ("purpose", "binding") `);
    await this.changeAllowed(queryRunner, true);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await this.changeAllowed(queryRunner, false);
    await queryRunner.query(`DROP INDEX "ix_passkey_challenges_binding" ON "passkey_challenges"`);
    await queryRunner.query(`DROP INDEX "ix_passkey_challenges_expires_at" ON "passkey_challenges"`);
    await queryRunner.query(`DROP TABLE "passkey_challenges"`);
    await queryRunner.query(`DROP INDEX "uq_passkeys_credential_id" ON "passkeys"`);
    await queryRunner.query(`DROP INDEX "ix_passkeys_user_id" ON "passkeys"`);
    await queryRunner.query(`DROP TABLE "passkeys"`);
  }

  /** Organizations that saved their sign-in policy before passkeys existed get the method too: it is on by default. */
  private async changeAllowed(queryRunner: QueryRunner, add: boolean): Promise<void> {
    const rows: { value: string }[] = await queryRunner.query(`SELECT "value" FROM "app_settings" WHERE "key" = 'security.mfa'`);
    const raw = rows[0]?.value;
    if (typeof raw !== 'string') return;
    try {
      const policy = JSON.parse(raw) as { contexts?: Record<string, { allowedMethods?: string[] }> };
      for (const context of Object.values(policy.contexts ?? {})) {
        if (!Array.isArray(context?.allowedMethods)) continue;
        const rest = context.allowedMethods.filter((method) => method !== 'passkey');
        context.allowedMethods = add ? [...rest, 'passkey'] : rest.length > 0 ? rest : context.allowedMethods;
      }
      await queryRunner.query(`UPDATE "app_settings" SET "value" = @0 WHERE "key" = 'security.mfa'`, [JSON.stringify(policy)]);
    } catch {
      // A policy that is not valid JSON is left as it is: the app falls back to its defaults for it.
    }
  }
}
