import type { MigrationInterface, QueryRunner } from 'typeorm';

export class LoginApprovals1797242000000 implements MigrationInterface {
  name = 'LoginApprovals1797242000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE \`login_approvals\` (\`id\` varchar(36) NOT NULL, \`user_id\` varchar(36) NOT NULL, \`mfa_session_id\` varchar(36) NOT NULL, \`kind\` varchar(10) NOT NULL, \`status\` varchar(10) NOT NULL, \`match_number\` int NOT NULL, \`code_hash\` varchar(64) NOT NULL, \`device_id_hash\` varchar(64) NULL, \`user_agent\` varchar(255) NULL, \`ip\` varchar(64) NULL, \`country\` varchar(2) NULL, \`region\` varchar(100) NULL, \`city\` varchar(100) NULL, \`requester_session_id\` varchar(36) NULL, \`decided_by_session_id\` varchar(36) NULL, \`decided_at\` datetime(3) NULL, \`created_at\` datetime(3) NOT NULL, \`expires_at\` datetime(3) NOT NULL, \`consumed_at\` datetime(3) NULL, INDEX \`ix_login_approvals_mfa_session\` (\`mfa_session_id\`), INDEX \`ix_login_approvals_user_status\` (\`user_id\`, \`status\`, \`expires_at\`), INDEX \`ix_login_approvals_user_created\` (\`user_id\`, \`created_at\`), INDEX \`ix_login_approvals_ip_created\` (\`ip\`, \`created_at\`), INDEX \`ix_login_approvals_expires_at\` (\`expires_at\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await this.changeAllowed(queryRunner, true);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await this.changeAllowed(queryRunner, false);
    await queryRunner.query(`DROP INDEX \`ix_login_approvals_expires_at\` ON \`login_approvals\``);
    await queryRunner.query(`DROP INDEX \`ix_login_approvals_ip_created\` ON \`login_approvals\``);
    await queryRunner.query(`DROP INDEX \`ix_login_approvals_user_created\` ON \`login_approvals\``);
    await queryRunner.query(`DROP INDEX \`ix_login_approvals_user_status\` ON \`login_approvals\``);
    await queryRunner.query(`DROP INDEX \`ix_login_approvals_mfa_session\` ON \`login_approvals\``);
    await queryRunner.query(`DROP TABLE \`login_approvals\``);
  }

  /** Organizations that saved their sign-in policy before "approve" existed get it too: it is on by default. */
  private async changeAllowed(queryRunner: QueryRunner, add: boolean): Promise<void> {
    const rows: { value: string }[] = await queryRunner.query(`SELECT \`value\` FROM \`app_settings\` WHERE \`key\` = 'security.mfa'`);
    const raw = rows[0]?.value;
    if (typeof raw !== 'string') return;
    try {
      const policy = JSON.parse(raw) as { contexts?: Record<string, { allowedMethods?: string[] }> };
      for (const context of Object.values(policy.contexts ?? {})) {
        if (!Array.isArray(context?.allowedMethods)) continue;
        const rest = context.allowedMethods.filter((method) => method !== 'approve');
        context.allowedMethods = add ? [...rest, 'approve'] : rest.length > 0 ? rest : context.allowedMethods;
      }
      await queryRunner.query(`UPDATE \`app_settings\` SET \`value\` = ? WHERE \`key\` = 'security.mfa'`, [JSON.stringify(policy)]);
    } catch {
      // A policy that is not valid JSON is left as it is: the app falls back to its defaults for it.
    }
  }
}
