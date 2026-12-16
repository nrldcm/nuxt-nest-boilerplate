import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ApprovalAction1797243000000 implements MigrationInterface {
  name = 'ApprovalAction1797243000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE \`login_approvals\` ADD \`action\` varchar(64) NULL`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE \`login_approvals\` DROP COLUMN \`action\``);
  }
}
