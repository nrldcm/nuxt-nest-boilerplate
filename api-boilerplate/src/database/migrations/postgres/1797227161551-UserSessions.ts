import type { MigrationInterface, QueryRunner } from 'typeorm';

export class UserSessions1797227161551 implements MigrationInterface {
  name = 'UserSessions1797227161551';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "user_sessions" ("id" character varying(36) NOT NULL, "user_id" character varying(36) NOT NULL, "family_id" character varying(128) NOT NULL, "device_id_hash" character varying(64), "user_agent" character varying(255), "browser" character varying(40) NOT NULL, "os" character varying(40) NOT NULL, "device_type" character varying(10) NOT NULL, "ip_first" character varying(64), "ip_last" character varying(64), "country" character varying(2), "region" character varying(100), "city" character varying(100), "auth_method" character varying(20) NOT NULL, "mfa_method" character varying(10), "created_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL, "last_seen_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL, "last_active_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL, "expires_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL, "ended_at" TIMESTAMP(3) WITH TIME ZONE, "end_reason" character varying(20), CONSTRAINT "PK_e93e031a5fed190d4789b6bfd83" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "ix_user_sessions_last_seen_at" ON "user_sessions"  ("last_seen_at") `);
    await queryRunner.query(`CREATE INDEX "ix_user_sessions_user_ended_seen" ON "user_sessions"  ("user_id", "ended_at", "last_seen_at") `);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_user_sessions_family_id" ON "user_sessions"  ("family_id") `);
    await queryRunner.query(`ALTER TABLE "user_devices" ADD "name" character varying(60)`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "user_devices" DROP COLUMN "name"`);
    await queryRunner.query(`DROP INDEX "public"."uq_user_sessions_family_id"`);
    await queryRunner.query(`DROP INDEX "public"."ix_user_sessions_user_ended_seen"`);
    await queryRunner.query(`DROP INDEX "public"."ix_user_sessions_last_seen_at"`);
    await queryRunner.query(`DROP TABLE "user_sessions"`);
  }
}
