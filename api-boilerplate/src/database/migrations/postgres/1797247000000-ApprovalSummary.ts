import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ApprovalSummary1797247000000 implements MigrationInterface {
  name = 'ApprovalSummary1797247000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "login_approvals" ADD "summary" character varying(160)`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "login_approvals" DROP COLUMN "summary"`);
  }
}
