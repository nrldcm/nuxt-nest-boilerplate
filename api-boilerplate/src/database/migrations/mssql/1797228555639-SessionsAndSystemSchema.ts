import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SessionsAndSystemSchema1797228555639 implements MigrationInterface {
  name = 'SessionsAndSystemSchema1797228555639';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "activity_notices" ("id" varchar(36) NOT NULL, "activity_id" varchar(36) NOT NULL, "notice_key" nvarchar(40) NOT NULL, "kind" nvarchar(20) NOT NULL, "severity" nvarchar(10) NOT NULL, "title" nvarchar(200) NOT NULL, "body" nvarchar(1000) NOT NULL, "audience" nvarchar(MAX) NOT NULL, "channels" nvarchar(MAX) NOT NULL, "state" nvarchar(10) NOT NULL, "created_at" datetime2(3) NOT NULL CONSTRAINT "DF_b7f7221ab140cafa82438ee2736" DEFAULT getdate(), "delivered_at" datetime2(3), CONSTRAINT "PK_41ab63c0396cb7829506a675acb" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "ix_activity_notices_state" ON "activity_notices" ("state", "created_at") `);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_activity_notices_key" ON "activity_notices" ("activity_id", "notice_key") `);
    await queryRunner.query(`CREATE TABLE "scheduled_activities" ("id" varchar(36) NOT NULL, "type" nvarchar(20) NOT NULL, "title" nvarchar(200) NOT NULL, "starts_at" datetime2(3) NOT NULL, "ends_at" datetime2(3), "timezone" nvarchar(64) NOT NULL, "payload" nvarchar(MAX) NOT NULL, "audience" nvarchar(MAX) NOT NULL, "impact" nvarchar(12) NOT NULL, "affected" nvarchar(MAX) NOT NULL, "message" nvarchar(500), "channels" nvarchar(MAX) NOT NULL, "reminders" nvarchar(MAX) NOT NULL, "status" nvarchar(12) NOT NULL, "created_by_id" varchar(36), "requires_approval" bit NOT NULL, "approved_by_id" varchar(36), "approved_at" datetime2(3), "cancelled_reason" nvarchar(500), "revision" int NOT NULL, "scheduled_at" datetime2(3) NOT NULL, "executed_at" datetime2(3), "started_at" datetime2(3), "ended_at" datetime2(3), "result" nvarchar(MAX), "created_at" datetime2(3) NOT NULL CONSTRAINT "DF_609446536482e446370b29724ac" DEFAULT getdate(), "updated_at" datetime2(3) NOT NULL CONSTRAINT "DF_ea99144b31c35d4b16e1b728212" DEFAULT getdate(), CONSTRAINT "PK_722903bd8521a18f73716b1f789" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "ix_scheduled_activities_starts" ON "scheduled_activities" ("starts_at") `);
    await queryRunner.query(`CREATE INDEX "ix_scheduled_activities_status_starts" ON "scheduled_activities" ("status", "starts_at") `);
    await queryRunner.query(`CREATE TABLE "scheduler_leases" ("name" varchar(100) NOT NULL, "holder" nvarchar(36) NOT NULL, "expires_at" datetime2(3) NOT NULL, CONSTRAINT "PK_1b6092e67e7e8d1fb616b8b9d71" PRIMARY KEY ("name"))`);
    await queryRunner.query(`CREATE TABLE "config_values" ("service" varchar(10) NOT NULL, "key" varchar(100) NOT NULL, "value" nvarchar(MAX), "value_enc" nvarchar(MAX), "fingerprint" nvarchar(8), "last4" nvarchar(4), "version" int NOT NULL, "updated_at" datetime2(3) NOT NULL CONSTRAINT "DF_2b357aa3fc4bfbe1199d04bc86a" DEFAULT getdate(), CONSTRAINT "PK_2705cd5e24731daaab94f70d521" PRIMARY KEY ("service", "key"))`);
    await queryRunner.query(`CREATE TABLE "config_versions" ("id" varchar(36) NOT NULL, "version" int NOT NULL, "service" nvarchar(10) NOT NULL, "changes" nvarchar(MAX) NOT NULL, "reason" nvarchar(500) NOT NULL, "status" nvarchar(12) NOT NULL, "created_by_id" varchar(36), "approved_by_id" varchar(36), "created_at" datetime2(3) NOT NULL CONSTRAINT "DF_43c094f38faf2bed4eb2bb68d66" DEFAULT getdate(), "applied_at" datetime2(3), "restored_from_version" int, "snapshot_enc" nvarchar(MAX) NOT NULL, CONSTRAINT "PK_bfe5d82a380b937e42bbb72109b" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "ix_config_versions_service_created" ON "config_versions" ("service", "created_at") `);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_config_versions_service_version" ON "config_versions" ("service", "version") `);
    await queryRunner.query(`CREATE TABLE "service_instances" ("id" varchar(36) NOT NULL, "service" nvarchar(10) NOT NULL, "hostname" nvarchar(255) NOT NULL, "pid" int NOT NULL, "version" nvarchar(40) NOT NULL, "config_version" int NOT NULL, "started_at" datetime2(3) NOT NULL, "last_seen_at" datetime2(3) NOT NULL, "status" nvarchar(12) NOT NULL, "memory_mb" int, "restart_requested_at" datetime2(3), "restart_mode" nvarchar(10), "restart_request_id" nvarchar(36), CONSTRAINT "PK_e953014223dbd76e755016bb507" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "ix_service_instances_restart_request" ON "service_instances" ("restart_request_id") `);
    await queryRunner.query(`CREATE INDEX "ix_service_instances_service_seen" ON "service_instances" ("service", "last_seen_at") `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "ix_service_instances_service_seen" ON "service_instances"`);
    await queryRunner.query(`DROP INDEX "ix_service_instances_restart_request" ON "service_instances"`);
    await queryRunner.query(`DROP TABLE "service_instances"`);
    await queryRunner.query(`DROP INDEX "uq_config_versions_service_version" ON "config_versions"`);
    await queryRunner.query(`DROP INDEX "ix_config_versions_service_created" ON "config_versions"`);
    await queryRunner.query(`DROP TABLE "config_versions"`);
    await queryRunner.query(`DROP TABLE "config_values"`);
    await queryRunner.query(`DROP TABLE "scheduler_leases"`);
    await queryRunner.query(`DROP INDEX "ix_scheduled_activities_status_starts" ON "scheduled_activities"`);
    await queryRunner.query(`DROP INDEX "ix_scheduled_activities_starts" ON "scheduled_activities"`);
    await queryRunner.query(`DROP TABLE "scheduled_activities"`);
    await queryRunner.query(`DROP INDEX "uq_activity_notices_key" ON "activity_notices"`);
    await queryRunner.query(`DROP INDEX "ix_activity_notices_state" ON "activity_notices"`);
    await queryRunner.query(`DROP TABLE "activity_notices"`);
  }
}
