import type { MigrationInterface, QueryRunner } from 'typeorm';

export class UserSessions1797227161551 implements MigrationInterface {
  name = 'UserSessions1797227161551';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE \`user_sessions\` (\`id\` varchar(36) NOT NULL, \`user_id\` varchar(36) NOT NULL, \`family_id\` varchar(128) NOT NULL, \`device_id_hash\` varchar(64) NULL, \`user_agent\` varchar(255) NULL, \`browser\` varchar(40) NOT NULL, \`os\` varchar(40) NOT NULL, \`device_type\` varchar(10) NOT NULL, \`ip_first\` varchar(64) NULL, \`ip_last\` varchar(64) NULL, \`country\` varchar(2) NULL, \`region\` varchar(100) NULL, \`city\` varchar(100) NULL, \`auth_method\` varchar(20) NOT NULL, \`mfa_method\` varchar(10) NULL, \`created_at\` datetime(3) NOT NULL, \`last_seen_at\` datetime(3) NOT NULL, \`last_active_at\` datetime(3) NOT NULL, \`expires_at\` datetime(3) NOT NULL, \`ended_at\` datetime(3) NULL, \`end_reason\` varchar(20) NULL, INDEX \`ix_user_sessions_last_seen_at\` (\`last_seen_at\`), INDEX \`ix_user_sessions_user_ended_seen\` (\`user_id\`, \`ended_at\`, \`last_seen_at\`), UNIQUE INDEX \`uq_user_sessions_family_id\` (\`family_id\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`ALTER TABLE \`user_devices\` ADD \`name\` varchar(60) NULL`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE \`user_devices\` DROP COLUMN \`name\``);
    await queryRunner.query(`DROP INDEX \`uq_user_sessions_family_id\` ON \`user_sessions\``);
    await queryRunner.query(`DROP INDEX \`ix_user_sessions_user_ended_seen\` ON \`user_sessions\``);
    await queryRunner.query(`DROP INDEX \`ix_user_sessions_last_seen_at\` ON \`user_sessions\``);
    await queryRunner.query(`DROP TABLE \`user_sessions\``);
  }
}
