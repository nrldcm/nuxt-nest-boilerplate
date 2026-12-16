import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Passkeys1797244000000 implements MigrationInterface {
  name = 'Passkeys1797244000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE \`passkeys\` (\`id\` varchar(36) NOT NULL, \`user_id\` varchar(36) NOT NULL, \`credential_id\` varchar(512) NOT NULL, \`user_handle\` varchar(64) NOT NULL, \`public_key\` text NOT NULL, \`counter\` bigint NOT NULL DEFAULT '0', \`transports\` varchar(100) NULL, \`device_type\` varchar(20) NOT NULL, \`backed_up\` tinyint NOT NULL DEFAULT 0, \`name\` varchar(60) NOT NULL, \`created_at\` datetime(3) NOT NULL, \`last_used_at\` datetime(3) NULL, INDEX \`ix_passkeys_user_id\` (\`user_id\`), UNIQUE INDEX \`uq_passkeys_credential_id\` (\`credential_id\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`passkey_challenges\` (\`id\` varchar(36) NOT NULL, \`purpose\` varchar(10) NOT NULL, \`binding\` varchar(64) NOT NULL, \`user_id\` varchar(36) NULL, \`challenge\` varchar(128) NOT NULL, \`user_handle\` varchar(64) NULL, \`created_at\` datetime(3) NOT NULL, \`expires_at\` datetime(3) NOT NULL, INDEX \`ix_passkey_challenges_expires_at\` (\`expires_at\`), INDEX \`ix_passkey_challenges_binding\` (\`purpose\`, \`binding\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await this.changeAllowed(queryRunner, true);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await this.changeAllowed(queryRunner, false);
    await queryRunner.query(`DROP INDEX \`ix_passkey_challenges_binding\` ON \`passkey_challenges\``);
    await queryRunner.query(`DROP INDEX \`ix_passkey_challenges_expires_at\` ON \`passkey_challenges\``);
    await queryRunner.query(`DROP TABLE \`passkey_challenges\``);
    await queryRunner.query(`DROP INDEX \`uq_passkeys_credential_id\` ON \`passkeys\``);
    await queryRunner.query(`DROP INDEX \`ix_passkeys_user_id\` ON \`passkeys\``);
    await queryRunner.query(`DROP TABLE \`passkeys\``);
  }

  /** Organizations that saved their sign-in policy before passkeys existed get the method too: it is on by default. */
  private async changeAllowed(queryRunner: QueryRunner, add: boolean): Promise<void> {
    const rows: { value: string }[] = await queryRunner.query(`SELECT \`value\` FROM \`app_settings\` WHERE \`key\` = 'security.mfa'`);
    const raw = rows[0]?.value;
    if (typeof raw !== 'string') return;
    try {
      const policy = JSON.parse(raw) as { contexts?: Record<string, { allowedMethods?: string[] }> };
      for (const context of Object.values(policy.contexts ?? {})) {
        if (!Array.isArray(context?.allowedMethods)) continue;
        const rest = context.allowedMethods.filter((method) => method !== 'passkey');
        context.allowedMethods = add ? [...rest, 'passkey'] : rest.length > 0 ? rest : context.allowedMethods;
      }
      await queryRunner.query(`UPDATE \`app_settings\` SET \`value\` = ? WHERE \`key\` = 'security.mfa'`, [JSON.stringify(policy)]);
    } catch {
      // A policy that is not valid JSON is left as it is: the app falls back to its defaults for it.
    }
  }
}
