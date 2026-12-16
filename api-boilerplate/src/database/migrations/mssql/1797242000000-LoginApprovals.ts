import type { MigrationInterface, QueryRunner } from 'typeorm';

export class LoginApprovals1797242000000 implements MigrationInterface {
  name = 'LoginApprovals1797242000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "login_approvals" ("id" varchar(36) NOT NULL, "user_id" varchar(36) NOT NULL, "mfa_session_id" varchar(36) NOT NULL, "kind" nvarchar(10) NOT NULL, "status" nvarchar(10) NOT NULL, "match_number" int NOT NULL, "code_hash" nvarchar(64) NOT NULL, "device_id_hash" nvarchar(64), "user_agent" nvarchar(255), "ip" nvarchar(64), "country" nvarchar(2), "region" nvarchar(100), "city" nvarchar(100), "requester_session_id" varchar(36), "decided_by_session_id" varchar(36), "decided_at" datetime2(3), "created_at" datetime2(3) NOT NULL, "expires_at" datetime2(3) NOT NULL, "consumed_at" datetime2(3), CONSTRAINT "PK_7c7912932dd2fde8e8580bd5547" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "ix_login_approvals_mfa_session" ON "login_approvals" ("mfa_session_id") `);
    await queryRunner.query(`CREATE INDEX "ix_login_approvals_user_status" ON "login_approvals" ("user_id", "status", "expires_at") `);
    await queryRunner.query(`CREATE INDEX "ix_login_approvals_user_created" ON "login_approvals" ("user_id", "created_at") `);
    await queryRunner.query(`CREATE INDEX "ix_login_approvals_ip_created" ON "login_approvals" ("ip", "created_at") `);
    await queryRunner.query(`CREATE INDEX "ix_login_approvals_expires_at" ON "login_approvals" ("expires_at") `);
    await this.changeAllowed(queryRunner, true);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await this.changeAllowed(queryRunner, false);
    await queryRunner.query(`DROP INDEX "ix_login_approvals_expires_at" ON "login_approvals"`);
    await queryRunner.query(`DROP INDEX "ix_login_approvals_ip_created" ON "login_approvals"`);
    await queryRunner.query(`DROP INDEX "ix_login_approvals_user_created" ON "login_approvals"`);
    await queryRunner.query(`DROP INDEX "ix_login_approvals_user_status" ON "login_approvals"`);
    await queryRunner.query(`DROP INDEX "ix_login_approvals_mfa_session" ON "login_approvals"`);
    await queryRunner.query(`DROP TABLE "login_approvals"`);
  }

  /** Organizations that saved their sign-in policy before "approve" existed get it too: it is on by default. */
  private async changeAllowed(queryRunner: QueryRunner, add: boolean): Promise<void> {
    const rows: { value: string }[] = await queryRunner.query(`SELECT "value" FROM "app_settings" WHERE "key" = 'security.mfa'`);
    const raw = rows[0]?.value;
    if (typeof raw !== 'string') return;
    try {
      const policy = JSON.parse(raw) as { contexts?: Record<string, { allowedMethods?: string[] }> };
      for (const context of Object.values(policy.contexts ?? {})) {
        if (!Array.isArray(context?.allowedMethods)) continue;
        const rest = context.allowedMethods.filter((method) => method !== 'approve');
        context.allowedMethods = add ? [...rest, 'approve'] : rest.length > 0 ? rest : context.allowedMethods;
      }
      await queryRunner.query(`UPDATE "app_settings" SET "value" = @0 WHERE "key" = 'security.mfa'`, [JSON.stringify(policy)]);
    } catch {
      // A policy that is not valid JSON is left as it is: the app falls back to its defaults for it.
    }
  }
}
