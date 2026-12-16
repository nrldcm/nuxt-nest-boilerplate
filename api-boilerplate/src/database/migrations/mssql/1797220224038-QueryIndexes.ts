import type { MigrationInterface, QueryRunner } from 'typeorm';

export class QueryIndexes1797220224038 implements MigrationInterface {
  name = 'QueryIndexes1797220224038';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "ix_audit_logs_created_at" ON "audit_logs"`);
    await queryRunner.query(`DROP INDEX "ix_audit_trail_created_at" ON "audit_trail"`);
    await queryRunner.query(`CREATE INDEX "ix_audit_logs_created_id" ON "audit_logs" ("created_at", "id") `);
    await queryRunner.query(`CREATE INDEX "ix_audit_trail_created_id" ON "audit_trail" ("created_at", "id") `);
    await queryRunner.query(`CREATE INDEX "ix_role_permissions_permission_id" ON "role_permissions" ("permission_id") `);
    await queryRunner.query(`CREATE INDEX "ix_users_created_by_created" ON "users" ("created_by_id", "created_at") `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "ix_users_created_by_created" ON "users"`);
    await queryRunner.query(`DROP INDEX "ix_role_permissions_permission_id" ON "role_permissions"`);
    await queryRunner.query(`DROP INDEX "ix_audit_trail_created_id" ON "audit_trail"`);
    await queryRunner.query(`DROP INDEX "ix_audit_logs_created_id" ON "audit_logs"`);
    await queryRunner.query(`CREATE INDEX "ix_audit_trail_created_at" ON "audit_trail" ("created_at") `);
    await queryRunner.query(`CREATE INDEX "ix_audit_logs_created_at" ON "audit_logs" ("created_at") `);
  }
}
