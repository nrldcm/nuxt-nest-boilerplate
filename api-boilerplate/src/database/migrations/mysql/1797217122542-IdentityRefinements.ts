import type { MigrationInterface, QueryRunner } from 'typeorm';

export class IdentityRefinements1797217122542 implements MigrationInterface {
  name = 'IdentityRefinements1797217122542';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE \`otp_challenges\` ADD \`ip\` varchar(64) NULL`);
    await queryRunner.query(`ALTER TABLE \`user_security_settings\` ADD \`pending_phone\` varchar(20) NULL`);
    await queryRunner.query(`CREATE INDEX \`ix_user_notifications_counts\` ON \`user_notifications\` (\`user_id\`, \`archived_at\`, \`read_at\`, \`severity\`, \`category\`)`);
    await queryRunner.query(`CREATE INDEX \`ix_otp_challenges_ip_sent\` ON \`otp_challenges\` (\`ip\`, \`last_sent_at\`)`);
    await queryRunner.query(`CREATE INDEX \`ix_otp_challenges_dest_sent\` ON \`otp_challenges\` (\`destination_hash\`, \`last_sent_at\`)`);
    await queryRunner.query(`CREATE INDEX \`ix_otp_challenges_user_sent\` ON \`otp_challenges\` (\`user_id\`, \`last_sent_at\`)`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX \`ix_otp_challenges_user_sent\` ON \`otp_challenges\``);
    await queryRunner.query(`DROP INDEX \`ix_otp_challenges_dest_sent\` ON \`otp_challenges\``);
    await queryRunner.query(`DROP INDEX \`ix_otp_challenges_ip_sent\` ON \`otp_challenges\``);
    await queryRunner.query(`DROP INDEX \`ix_user_notifications_counts\` ON \`user_notifications\``);
    await queryRunner.query(`ALTER TABLE \`user_security_settings\` DROP COLUMN \`pending_phone\``);
    await queryRunner.query(`ALTER TABLE \`otp_challenges\` DROP COLUMN \`ip\``);
  }
}
