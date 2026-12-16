import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SessionsAndSystemSchema1797228555639 implements MigrationInterface {
  name = 'SessionsAndSystemSchema1797228555639';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "activity_notices" ("id" character varying(36) NOT NULL, "activity_id" character varying(36) NOT NULL, "notice_key" character varying(40) NOT NULL, "kind" character varying(20) NOT NULL, "severity" character varying(10) NOT NULL, "title" character varying(200) NOT NULL, "body" character varying(1000) NOT NULL, "audience" text NOT NULL, "channels" text NOT NULL, "state" character varying(10) NOT NULL, "created_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT now(), "delivered_at" TIMESTAMP(3) WITH TIME ZONE, CONSTRAINT "PK_41ab63c0396cb7829506a675acb" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "ix_activity_notices_state" ON "activity_notices"  ("state", "created_at") `);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_activity_notices_key" ON "activity_notices"  ("activity_id", "notice_key") `);
    await queryRunner.query(`CREATE TABLE "scheduled_activities" ("id" character varying(36) NOT NULL, "type" character varying(20) NOT NULL, "title" character varying(200) NOT NULL, "starts_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL, "ends_at" TIMESTAMP(3) WITH TIME ZONE, "timezone" character varying(64) NOT NULL, "payload" text NOT NULL, "audience" text NOT NULL, "impact" character varying(12) NOT NULL, "affected" text NOT NULL, "message" character varying(500), "channels" text NOT NULL, "reminders" text NOT NULL, "status" character varying(12) NOT NULL, "created_by_id" character varying(36), "requires_approval" boolean NOT NULL, "approved_by_id" character varying(36), "approved_at" TIMESTAMP(3) WITH TIME ZONE, "cancelled_reason" character varying(500), "revision" integer NOT NULL, "scheduled_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL, "executed_at" TIMESTAMP(3) WITH TIME ZONE, "started_at" TIMESTAMP(3) WITH TIME ZONE, "ended_at" TIMESTAMP(3) WITH TIME ZONE, "result" text, "created_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_722903bd8521a18f73716b1f789" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "ix_scheduled_activities_starts" ON "scheduled_activities"  ("starts_at") `);
    await queryRunner.query(`CREATE INDEX "ix_scheduled_activities_status_starts" ON "scheduled_activities"  ("status", "starts_at") `);
    await queryRunner.query(`CREATE TABLE "scheduler_leases" ("name" character varying(100) NOT NULL, "holder" character varying(36) NOT NULL, "expires_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL, CONSTRAINT "PK_1b6092e67e7e8d1fb616b8b9d71" PRIMARY KEY ("name"))`);
    await queryRunner.query(`CREATE TABLE "config_values" ("service" character varying(10) NOT NULL, "key" character varying(100) NOT NULL, "value" text, "value_enc" text, "fingerprint" character varying(8), "last4" character varying(4), "version" integer NOT NULL, "updated_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_2705cd5e24731daaab94f70d521" PRIMARY KEY ("service", "key"))`);
    await queryRunner.query(`CREATE TABLE "config_versions" ("id" character varying(36) NOT NULL, "version" integer NOT NULL, "service" character varying(10) NOT NULL, "changes" text NOT NULL, "reason" character varying(500) NOT NULL, "status" character varying(12) NOT NULL, "created_by_id" character varying(36), "approved_by_id" character varying(36), "created_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT now(), "applied_at" TIMESTAMP(3) WITH TIME ZONE, "restored_from_version" integer, "snapshot_enc" text NOT NULL, CONSTRAINT "PK_bfe5d82a380b937e42bbb72109b" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "ix_config_versions_service_created" ON "config_versions"  ("service", "created_at") `);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_config_versions_service_version" ON "config_versions"  ("service", "version") `);
    await queryRunner.query(`CREATE TABLE "service_instances" ("id" character varying(36) NOT NULL, "service" character varying(10) NOT NULL, "hostname" character varying(255) NOT NULL, "pid" integer NOT NULL, "version" character varying(40) NOT NULL, "config_version" integer NOT NULL, "started_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL, "last_seen_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL, "status" character varying(12) NOT NULL, "memory_mb" integer, "restart_requested_at" TIMESTAMP(3) WITH TIME ZONE, "restart_mode" character varying(10), "restart_request_id" character varying(36), CONSTRAINT "PK_e953014223dbd76e755016bb507" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "ix_service_instances_restart_request" ON "service_instances"  ("restart_request_id") `);
    await queryRunner.query(`CREATE INDEX "ix_service_instances_service_seen" ON "service_instances"  ("service", "last_seen_at") `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."ix_service_instances_service_seen"`);
    await queryRunner.query(`DROP INDEX "public"."ix_service_instances_restart_request"`);
    await queryRunner.query(`DROP TABLE "service_instances"`);
    await queryRunner.query(`DROP INDEX "public"."uq_config_versions_service_version"`);
    await queryRunner.query(`DROP INDEX "public"."ix_config_versions_service_created"`);
    await queryRunner.query(`DROP TABLE "config_versions"`);
    await queryRunner.query(`DROP TABLE "config_values"`);
    await queryRunner.query(`DROP TABLE "scheduler_leases"`);
    await queryRunner.query(`DROP INDEX "public"."ix_scheduled_activities_status_starts"`);
    await queryRunner.query(`DROP INDEX "public"."ix_scheduled_activities_starts"`);
    await queryRunner.query(`DROP TABLE "scheduled_activities"`);
    await queryRunner.query(`DROP INDEX "public"."uq_activity_notices_key"`);
    await queryRunner.query(`DROP INDEX "public"."ix_activity_notices_state"`);
    await queryRunner.query(`DROP TABLE "activity_notices"`);
  }
}
