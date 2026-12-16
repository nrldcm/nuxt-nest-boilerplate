import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SsoProvider1797228636597 implements MigrationInterface {
  name = 'SsoProvider1797228636597';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE \`sso_clients\` (\`id\` varchar(36) NOT NULL, \`client_id\` varchar(64) NOT NULL, \`name\` varchar(100) NOT NULL, \`type\` varchar(20) NOT NULL, \`secret_hash\` varchar(64) NULL, \`redirect_uris\` text NOT NULL, \`post_logout_redirect_uris\` text NOT NULL, \`allowed_scopes\` text NOT NULL, \`enabled\` tinyint NOT NULL DEFAULT 1, \`created_by_id\` varchar(36) NULL, \`secret_rotated_at\` datetime(3) NULL, \`created_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), \`updated_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3), \`row_version\` int NOT NULL, UNIQUE INDEX \`uq_sso_clients_client_id\` (\`client_id\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`sso_authorization_codes\` (\`id\` varchar(36) NOT NULL, \`code_hash\` varchar(64) NOT NULL, \`client_id\` varchar(64) NOT NULL, \`user_id\` varchar(36) NOT NULL, \`session_id\` varchar(36) NULL, \`redirect_uri\` varchar(1024) NOT NULL, \`code_challenge\` varchar(64) NOT NULL, \`nonce\` varchar(255) NULL, \`scope\` varchar(512) NOT NULL, \`auth_time\` datetime(3) NOT NULL, \`auth_method\` varchar(20) NOT NULL, \`mfa_method\` varchar(10) NULL, \`expires_at\` datetime(3) NOT NULL, \`used_at\` datetime(3) NULL, \`issued_session_id\` varchar(36) NULL, \`created_at\` datetime(3) NOT NULL, INDEX \`ix_sso_authorization_codes_expires_at\` (\`expires_at\`), UNIQUE INDEX \`uq_sso_authorization_codes_code_hash\` (\`code_hash\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX \`uq_sso_authorization_codes_code_hash\` ON \`sso_authorization_codes\``);
    await queryRunner.query(`DROP INDEX \`ix_sso_authorization_codes_expires_at\` ON \`sso_authorization_codes\``);
    await queryRunner.query(`DROP TABLE \`sso_authorization_codes\``);
    await queryRunner.query(`DROP INDEX \`uq_sso_clients_client_id\` ON \`sso_clients\``);
    await queryRunner.query(`DROP TABLE \`sso_clients\``);
  }
}
