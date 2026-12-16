import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SessionApp1797241000000 implements MigrationInterface {
  name = 'SessionApp1797241000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE \`user_sessions\` ADD \`client_id\` varchar(64) NULL`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE \`user_sessions\` DROP COLUMN \`client_id\``);
  }
}
