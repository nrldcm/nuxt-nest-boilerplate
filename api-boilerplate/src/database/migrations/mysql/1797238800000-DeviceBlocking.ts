import type { MigrationInterface, QueryRunner } from 'typeorm';

export class DeviceBlocking1797238800000 implements MigrationInterface {
  name = 'DeviceBlocking1797238800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE \`user_devices\` ADD \`blocked_at\` datetime(3) NULL`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE \`user_devices\` DROP COLUMN \`blocked_at\``);
  }
}
