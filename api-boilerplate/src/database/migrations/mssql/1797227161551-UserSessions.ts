import type { MigrationInterface, QueryRunner } from 'typeorm';

export class UserSessions1797227161551 implements MigrationInterface {
  name = 'UserSessions1797227161551';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "user_sessions" ("id" varchar(36) NOT NULL, "user_id" varchar(36) NOT NULL, "family_id" nvarchar(128) NOT NULL, "device_id_hash" nvarchar(64), "user_agent" nvarchar(255), "browser" nvarchar(40) NOT NULL, "os" nvarchar(40) NOT NULL, "device_type" nvarchar(10) NOT NULL, "ip_first" nvarchar(64), "ip_last" nvarchar(64), "country" nvarchar(2), "region" nvarchar(100), "city" nvarchar(100), "auth_method" nvarchar(20) NOT NULL, "mfa_method" nvarchar(10), "created_at" datetime2(3) NOT NULL, "last_seen_at" datetime2(3) NOT NULL, "last_active_at" datetime2(3) NOT NULL, "expires_at" datetime2(3) NOT NULL, "ended_at" datetime2(3), "end_reason" nvarchar(20), CONSTRAINT "PK_e93e031a5fed190d4789b6bfd83" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "ix_user_sessions_last_seen_at" ON "user_sessions" ("last_seen_at") `);
    await queryRunner.query(`CREATE INDEX "ix_user_sessions_user_ended_seen" ON "user_sessions" ("user_id", "ended_at", "last_seen_at") `);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_user_sessions_family_id" ON "user_sessions" ("family_id") `);
    await queryRunner.query(`ALTER TABLE "user_devices" ADD "name" nvarchar(60)`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "user_devices" DROP COLUMN "name"`);
    await queryRunner.query(`DROP INDEX "uq_user_sessions_family_id" ON "user_sessions"`);
    await queryRunner.query(`DROP INDEX "ix_user_sessions_user_ended_seen" ON "user_sessions"`);
    await queryRunner.query(`DROP INDEX "ix_user_sessions_last_seen_at" ON "user_sessions"`);
    await queryRunner.query(`DROP TABLE "user_sessions"`);
  }
}
