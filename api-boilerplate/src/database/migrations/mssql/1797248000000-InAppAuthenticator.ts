import type { MigrationInterface, QueryRunner } from 'typeorm';

export class InAppAuthenticator1797248000000 implements MigrationInterface {
  name = 'InAppAuthenticator1797248000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "user_security_settings" ADD "inapp_authenticator" bit NOT NULL CONSTRAINT "DF_705743f8bbb227af00992fc4c83" DEFAULT 0`);
    await queryRunner.query(`ALTER TABLE "user_sessions" ADD "inapp_used_step" int`);
    await this.changeAllowed(queryRunner, true);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await this.changeAllowed(queryRunner, false);
    await queryRunner.query(`ALTER TABLE "user_sessions" DROP COLUMN "inapp_used_step"`);
    await queryRunner.query(`ALTER TABLE "user_security_settings" DROP CONSTRAINT "DF_705743f8bbb227af00992fc4c83"`);
    await queryRunner.query(`ALTER TABLE "user_security_settings" DROP COLUMN "inapp_authenticator"`);
  }

  /** Organizations that saved their sign-in policy before the in-app authenticator existed get the method too, right after "approve". */
  private async changeAllowed(queryRunner: QueryRunner, add: boolean): Promise<void> {
    const rows: { value: string }[] = await queryRunner.query(`SELECT "value" FROM "app_settings" WHERE "key" = 'security.mfa'`);
    const raw = rows[0]?.value;
    if (typeof raw !== 'string') return;
    try {
      const policy = JSON.parse(raw) as { contexts?: Record<string, { allowedMethods?: string[] }> };
      for (const context of Object.values(policy.contexts ?? {})) {
        if (!Array.isArray(context?.allowedMethods)) continue;
        const rest = context.allowedMethods.filter((method) => method !== 'inapp');
        const at = rest.indexOf('approve');
        context.allowedMethods = add ? (at >= 0 ? [...rest.slice(0, at + 1), 'inapp', ...rest.slice(at + 1)] : [...rest, 'inapp']) : rest.length > 0 ? rest : context.allowedMethods;
      }
      await queryRunner.query(`UPDATE "app_settings" SET "value" = @0 WHERE "key" = 'security.mfa'`, [JSON.stringify(policy)]);
    } catch {
      // A policy that is not valid JSON is left as it is: the app falls back to its defaults for it.
    }
  }
}
