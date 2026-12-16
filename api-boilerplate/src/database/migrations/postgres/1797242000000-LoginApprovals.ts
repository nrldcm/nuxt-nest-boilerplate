import type { MigrationInterface, QueryRunner } from 'typeorm';

export class LoginApprovals1797242000000 implements MigrationInterface {
  name = 'LoginApprovals1797242000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "login_approvals" ("id" character varying(36) NOT NULL, "user_id" character varying(36) NOT NULL, "mfa_session_id" character varying(36) NOT NULL, "kind" character varying(10) NOT NULL, "status" character varying(10) NOT NULL, "match_number" int NOT NULL, "code_hash" character varying(64) NOT NULL, "device_id_hash" character varying(64), "user_agent" character varying(255), "ip" character varying(64), "country" character varying(2), "region" character varying(100), "city" character varying(100), "requester_session_id" character varying(36), "decided_by_session_id" character varying(36), "decided_at" TIMESTAMP(3) WITH TIME ZONE, "created_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL, "expires_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL, "consumed_at" TIMESTAMP(3) WITH TIME ZONE, CONSTRAINT "PK_7c7912932dd2fde8e8580bd5547" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "ix_login_approvals_mfa_session" ON "login_approvals"  ("mfa_session_id") `);
    await queryRunner.query(`CREATE INDEX "ix_login_approvals_user_status" ON "login_approvals"  ("user_id", "status", "expires_at") `);
    await queryRunner.query(`CREATE INDEX "ix_login_approvals_user_created" ON "login_approvals"  ("user_id", "created_at") `);
    await queryRunner.query(`CREATE INDEX "ix_login_approvals_ip_created" ON "login_approvals"  ("ip", "created_at") `);
    await queryRunner.query(`CREATE INDEX "ix_login_approvals_expires_at" ON "login_approvals"  ("expires_at") `);
    await this.changeAllowed(queryRunner, true);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await this.changeAllowed(queryRunner, false);
    await queryRunner.query(`DROP INDEX "public"."ix_login_approvals_expires_at"`);
    await queryRunner.query(`DROP INDEX "public"."ix_login_approvals_ip_created"`);
    await queryRunner.query(`DROP INDEX "public"."ix_login_approvals_user_created"`);
    await queryRunner.query(`DROP INDEX "public"."ix_login_approvals_user_status"`);
    await queryRunner.query(`DROP INDEX "public"."ix_login_approvals_mfa_session"`);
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
      await queryRunner.query(`UPDATE "app_settings" SET "value" = $1 WHERE "key" = 'security.mfa'`, [JSON.stringify(policy)]);
    } catch {
      // A policy that is not valid JSON is left as it is: the app falls back to its defaults for it.
    }
  }
}
