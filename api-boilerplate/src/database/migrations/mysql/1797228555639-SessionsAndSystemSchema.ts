import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SessionsAndSystemSchema1797228555639 implements MigrationInterface {
  name = 'SessionsAndSystemSchema1797228555639';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE \`activity_notices\` (\`id\` varchar(36) NOT NULL, \`activity_id\` varchar(36) NOT NULL, \`notice_key\` varchar(40) NOT NULL, \`kind\` varchar(20) NOT NULL, \`severity\` varchar(10) NOT NULL, \`title\` varchar(200) NOT NULL, \`body\` varchar(1000) NOT NULL, \`audience\` text NOT NULL, \`channels\` text NOT NULL, \`state\` varchar(10) NOT NULL, \`created_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), \`delivered_at\` datetime(3) NULL, INDEX \`ix_activity_notices_state\` (\`state\`, \`created_at\`), UNIQUE INDEX \`uq_activity_notices_key\` (\`activity_id\`, \`notice_key\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`scheduled_activities\` (\`id\` varchar(36) NOT NULL, \`type\` varchar(20) NOT NULL, \`title\` varchar(200) NOT NULL, \`starts_at\` datetime(3) NOT NULL, \`ends_at\` datetime(3) NULL, \`timezone\` varchar(64) NOT NULL, \`payload\` text NOT NULL, \`audience\` text NOT NULL, \`impact\` varchar(12) NOT NULL, \`affected\` text NOT NULL, \`message\` varchar(500) NULL, \`channels\` text NOT NULL, \`reminders\` text NOT NULL, \`status\` varchar(12) NOT NULL, \`created_by_id\` varchar(36) NULL, \`requires_approval\` tinyint NOT NULL, \`approved_by_id\` varchar(36) NULL, \`approved_at\` datetime(3) NULL, \`cancelled_reason\` varchar(500) NULL, \`revision\` int NOT NULL, \`scheduled_at\` datetime(3) NOT NULL, \`executed_at\` datetime(3) NULL, \`started_at\` datetime(3) NULL, \`ended_at\` datetime(3) NULL, \`result\` text NULL, \`created_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), \`updated_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3), INDEX \`ix_scheduled_activities_starts\` (\`starts_at\`), INDEX \`ix_scheduled_activities_status_starts\` (\`status\`, \`starts_at\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`scheduler_leases\` (\`name\` varchar(100) NOT NULL, \`holder\` varchar(36) NOT NULL, \`expires_at\` datetime(3) NOT NULL, PRIMARY KEY (\`name\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`config_values\` (\`service\` varchar(10) NOT NULL, \`key\` varchar(100) NOT NULL, \`value\` text NULL, \`value_enc\` text NULL, \`fingerprint\` varchar(8) NULL, \`last4\` varchar(4) NULL, \`version\` int NOT NULL, \`updated_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3), PRIMARY KEY (\`service\`, \`key\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`config_versions\` (\`id\` varchar(36) NOT NULL, \`version\` int NOT NULL, \`service\` varchar(10) NOT NULL, \`changes\` text NOT NULL, \`reason\` varchar(500) NOT NULL, \`status\` varchar(12) NOT NULL, \`created_by_id\` varchar(36) NULL, \`approved_by_id\` varchar(36) NULL, \`created_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), \`applied_at\` datetime(3) NULL, \`restored_from_version\` int NULL, \`snapshot_enc\` text NOT NULL, INDEX \`ix_config_versions_service_created\` (\`service\`, \`created_at\`), UNIQUE INDEX \`uq_config_versions_service_version\` (\`service\`, \`version\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`service_instances\` (\`id\` varchar(36) NOT NULL, \`service\` varchar(10) NOT NULL, \`hostname\` varchar(255) NOT NULL, \`pid\` int NOT NULL, \`version\` varchar(40) NOT NULL, \`config_version\` int NOT NULL, \`started_at\` datetime(3) NOT NULL, \`last_seen_at\` datetime(3) NOT NULL, \`status\` varchar(12) NOT NULL, \`memory_mb\` int NULL, \`restart_requested_at\` datetime(3) NULL, \`restart_mode\` varchar(10) NULL, \`restart_request_id\` varchar(36) NULL, INDEX \`ix_service_instances_restart_request\` (\`restart_request_id\`), INDEX \`ix_service_instances_service_seen\` (\`service\`, \`last_seen_at\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX \`ix_service_instances_service_seen\` ON \`service_instances\``);
    await queryRunner.query(`DROP INDEX \`ix_service_instances_restart_request\` ON \`service_instances\``);
    await queryRunner.query(`DROP TABLE \`service_instances\``);
    await queryRunner.query(`DROP INDEX \`uq_config_versions_service_version\` ON \`config_versions\``);
    await queryRunner.query(`DROP INDEX \`ix_config_versions_service_created\` ON \`config_versions\``);
    await queryRunner.query(`DROP TABLE \`config_versions\``);
    await queryRunner.query(`DROP TABLE \`config_values\``);
    await queryRunner.query(`DROP TABLE \`scheduler_leases\``);
    await queryRunner.query(`DROP INDEX \`ix_scheduled_activities_status_starts\` ON \`scheduled_activities\``);
    await queryRunner.query(`DROP INDEX \`ix_scheduled_activities_starts\` ON \`scheduled_activities\``);
    await queryRunner.query(`DROP TABLE \`scheduled_activities\``);
    await queryRunner.query(`DROP INDEX \`uq_activity_notices_key\` ON \`activity_notices\``);
    await queryRunner.query(`DROP INDEX \`ix_activity_notices_state\` ON \`activity_notices\``);
    await queryRunner.query(`DROP TABLE \`activity_notices\``);
  }
}
