import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ApprovalAction1797243000000 implements MigrationInterface {
  name = 'ApprovalAction1797243000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "login_approvals" ADD "action" character varying(64)`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "login_approvals" DROP COLUMN "action"`);
  }
}
