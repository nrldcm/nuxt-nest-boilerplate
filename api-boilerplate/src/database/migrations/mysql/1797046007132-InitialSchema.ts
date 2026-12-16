import type { MigrationInterface, QueryRunner } from 'typeorm';

export class InitialSchema1797046007132 implements MigrationInterface {
  name = 'InitialSchema1797046007132';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE \`audit_logs\` (\`id\` varchar(36) NOT NULL, \`request_id\` varchar(64) NOT NULL, \`method\` varchar(10) NOT NULL, \`path\` varchar(1000) NOT NULL, \`route\` varchar(255) NULL, \`status_code\` int NOT NULL, \`duration_ms\` int NOT NULL, \`ip\` varchar(64) NOT NULL, \`user_id\` varchar(36) NULL, \`user_agent\` varchar(512) NULL, \`origin\` varchar(255) NULL, \`referer\` varchar(1000) NULL, \`request_bytes\` int NULL, \`response_bytes\` int NULL, \`query\` text NULL, \`headers\` text NULL, \`created_at\` datetime(3) NOT NULL, INDEX \`ix_audit_logs_request_id\` (\`request_id\`), INDEX \`ix_audit_logs_ip_created\` (\`ip\`, \`created_at\`), INDEX \`ix_audit_logs_route_created\` (\`route\`, \`created_at\`), INDEX \`ix_audit_logs_status_created\` (\`status_code\`, \`created_at\`), INDEX \`ix_audit_logs_user_created\` (\`user_id\`, \`created_at\`), INDEX \`ix_audit_logs_created_at\` (\`created_at\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`audit_trail\` (\`id\` varchar(36) NOT NULL, \`actor_id\` varchar(36) NULL, \`action\` varchar(100) NOT NULL, \`resource_type\` varchar(50) NULL, \`resource_id\` varchar(100) NULL, \`outcome\` varchar(20) NOT NULL, \`ip\` varchar(64) NULL, \`user_agent\` varchar(255) NULL, \`request_id\` varchar(64) NULL, \`details\` text NULL, \`created_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), INDEX \`ix_audit_trail_request_id\` (\`request_id\`), INDEX \`ix_audit_trail_resource\` (\`resource_type\`, \`resource_id\`, \`created_at\`), INDEX \`ix_audit_trail_action_created\` (\`action\`, \`created_at\`), INDEX \`ix_audit_trail_actor_created\` (\`actor_id\`, \`created_at\`), INDEX \`ix_audit_trail_created_at\` (\`created_at\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`refresh_tokens\` (\`id\` varchar(128) NOT NULL, \`family_id\` varchar(128) NOT NULL, \`user_id\` varchar(64) NOT NULL, \`created_at\` datetime(3) NOT NULL, \`expires_at\` datetime(3) NOT NULL, \`family_expires_at\` datetime(3) NOT NULL, \`used_at\` datetime(3) NULL, \`claims\` text NULL, INDEX \`ix_refresh_tokens_family_expires_at\` (\`family_expires_at\`), INDEX \`ix_refresh_tokens_user_id\` (\`user_id\`), INDEX \`ix_refresh_tokens_family_id\` (\`family_id\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`refresh_token_revocations\` (\`family_id\` varchar(128) NOT NULL, \`user_id\` varchar(64) NOT NULL, \`revoked_at\` datetime(3) NOT NULL, \`expires_at\` datetime(3) NOT NULL, INDEX \`ix_refresh_token_revocations_expires_at\` (\`expires_at\`), PRIMARY KEY (\`family_id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`mfa_totp\` (\`user_id\` varchar(64) NOT NULL, \`secret\` varchar(1024) NOT NULL, \`confirmed\` tinyint NOT NULL, \`pending_secret\` varchar(1024) NULL, \`last_used_step\` int NULL, PRIMARY KEY (\`user_id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`mfa_recovery_codes\` (\`id\` varchar(36) NOT NULL, \`user_id\` varchar(64) NOT NULL, \`hash\` varchar(255) NOT NULL, UNIQUE INDEX \`uq_mfa_recovery_codes_user_hash\` (\`user_id\`, \`hash\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`mfa_failures\` (\`id\` varchar(36) NOT NULL, \`user_id\` varchar(64) NOT NULL, \`at\` datetime(3) NOT NULL, INDEX \`ix_mfa_failures_user_at\` (\`user_id\`, \`at\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`policies\` (\`id\` varchar(36) NOT NULL, \`name\` varchar(100) NOT NULL, \`description\` varchar(500) NULL, \`effect\` varchar(10) NOT NULL, \`actions\` text NOT NULL, \`condition\` text NULL, \`fields\` text NULL, \`enabled\` tinyint NOT NULL DEFAULT 1, \`is_system\` tinyint NOT NULL DEFAULT 0, \`created_by_id\` varchar(36) NULL, \`updated_by_id\` varchar(36) NULL, \`created_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), \`updated_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3), \`row_version\` int NOT NULL, UNIQUE INDEX \`uq_policies_name\` (\`name\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`permissions\` (\`id\` varchar(36) NOT NULL, \`code\` varchar(100) NOT NULL, \`description\` varchar(255) NOT NULL, \`created_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), UNIQUE INDEX \`uq_permissions_code\` (\`code\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`roles\` (\`id\` varchar(36) NOT NULL, \`name\` varchar(64) NOT NULL, \`description\` varchar(255) NULL, \`level\` int NOT NULL, \`is_system\` tinyint NOT NULL DEFAULT 0, \`created_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), \`updated_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3), \`row_version\` int NOT NULL, UNIQUE INDEX \`uq_roles_name\` (\`name\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`role_permissions\` (\`id\` varchar(36) NOT NULL, \`role_id\` varchar(36) NOT NULL, \`permission_id\` varchar(36) NOT NULL, \`condition\` text NULL, \`fields\` text NULL, UNIQUE INDEX \`uq_role_permissions_role_permission\` (\`role_id\`, \`permission_id\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`users\` (\`id\` varchar(36) NOT NULL, \`email\` varchar(320) NOT NULL, \`password_hash\` varchar(255) NOT NULL, \`first_name\` varchar(100) NOT NULL, \`last_name\` varchar(100) NOT NULL, \`department\` varchar(100) NULL, \`status\` varchar(20) NOT NULL, \`failed_login_count\` int NOT NULL DEFAULT '0', \`locked_until\` datetime(3) NULL, \`last_login_at\` datetime(3) NULL, \`password_changed_at\` datetime(3) NULL, \`sessions_valid_after\` datetime(3) NULL, \`created_by_id\` varchar(36) NULL, \`created_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), \`updated_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3), \`deleted_at\` datetime(3) NULL, \`row_version\` int NOT NULL, INDEX \`ix_users_status_created\` (\`status\`, \`created_at\`), INDEX \`ix_users_last_name\` (\`last_name\`), INDEX \`ix_users_created_at\` (\`created_at\`), INDEX \`ix_users_department_created\` (\`department\`, \`created_at\`), UNIQUE INDEX \`uq_users_email\` (\`email\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`user_roles\` (\`user_id\` varchar(36) NOT NULL, \`role_id\` varchar(36) NOT NULL, INDEX \`IDX_87b8888186ca9769c960e92687\` (\`user_id\`), INDEX \`IDX_b23c65e50a758245a33ee35fda\` (\`role_id\`), PRIMARY KEY (\`user_id\`, \`role_id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`ALTER TABLE \`role_permissions\` ADD CONSTRAINT \`FK_178199805b901ccd220ab7740ec\` FOREIGN KEY (\`role_id\`) REFERENCES \`roles\`(\`id\`) ON DELETE CASCADE ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE \`role_permissions\` ADD CONSTRAINT \`FK_17022daf3f885f7d35423e9971e\` FOREIGN KEY (\`permission_id\`) REFERENCES \`permissions\`(\`id\`) ON DELETE CASCADE ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE \`user_roles\` ADD CONSTRAINT \`FK_87b8888186ca9769c960e926870\` FOREIGN KEY (\`user_id\`) REFERENCES \`users\`(\`id\`) ON DELETE CASCADE ON UPDATE CASCADE`);
    await queryRunner.query(`ALTER TABLE \`user_roles\` ADD CONSTRAINT \`FK_b23c65e50a758245a33ee35fda1\` FOREIGN KEY (\`role_id\`) REFERENCES \`roles\`(\`id\`) ON DELETE CASCADE ON UPDATE CASCADE`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE \`user_roles\` DROP FOREIGN KEY \`FK_b23c65e50a758245a33ee35fda1\``);
    await queryRunner.query(`ALTER TABLE \`user_roles\` DROP FOREIGN KEY \`FK_87b8888186ca9769c960e926870\``);
    await queryRunner.query(`ALTER TABLE \`role_permissions\` DROP FOREIGN KEY \`FK_17022daf3f885f7d35423e9971e\``);
    await queryRunner.query(`ALTER TABLE \`role_permissions\` DROP FOREIGN KEY \`FK_178199805b901ccd220ab7740ec\``);
    await queryRunner.query(`DROP INDEX \`IDX_b23c65e50a758245a33ee35fda\` ON \`user_roles\``);
    await queryRunner.query(`DROP INDEX \`IDX_87b8888186ca9769c960e92687\` ON \`user_roles\``);
    await queryRunner.query(`DROP TABLE \`user_roles\``);
    await queryRunner.query(`DROP INDEX \`uq_users_email\` ON \`users\``);
    await queryRunner.query(`DROP INDEX \`ix_users_department_created\` ON \`users\``);
    await queryRunner.query(`DROP INDEX \`ix_users_created_at\` ON \`users\``);
    await queryRunner.query(`DROP INDEX \`ix_users_last_name\` ON \`users\``);
    await queryRunner.query(`DROP INDEX \`ix_users_status_created\` ON \`users\``);
    await queryRunner.query(`DROP TABLE \`users\``);
    await queryRunner.query(`DROP INDEX \`uq_role_permissions_role_permission\` ON \`role_permissions\``);
    await queryRunner.query(`DROP TABLE \`role_permissions\``);
    await queryRunner.query(`DROP INDEX \`uq_roles_name\` ON \`roles\``);
    await queryRunner.query(`DROP TABLE \`roles\``);
    await queryRunner.query(`DROP INDEX \`uq_permissions_code\` ON \`permissions\``);
    await queryRunner.query(`DROP TABLE \`permissions\``);
    await queryRunner.query(`DROP INDEX \`uq_policies_name\` ON \`policies\``);
    await queryRunner.query(`DROP TABLE \`policies\``);
    await queryRunner.query(`DROP INDEX \`ix_mfa_failures_user_at\` ON \`mfa_failures\``);
    await queryRunner.query(`DROP TABLE \`mfa_failures\``);
    await queryRunner.query(`DROP INDEX \`uq_mfa_recovery_codes_user_hash\` ON \`mfa_recovery_codes\``);
    await queryRunner.query(`DROP TABLE \`mfa_recovery_codes\``);
    await queryRunner.query(`DROP TABLE \`mfa_totp\``);
    await queryRunner.query(`DROP INDEX \`ix_refresh_token_revocations_expires_at\` ON \`refresh_token_revocations\``);
    await queryRunner.query(`DROP TABLE \`refresh_token_revocations\``);
    await queryRunner.query(`DROP INDEX \`ix_refresh_tokens_family_id\` ON \`refresh_tokens\``);
    await queryRunner.query(`DROP INDEX \`ix_refresh_tokens_user_id\` ON \`refresh_tokens\``);
    await queryRunner.query(`DROP INDEX \`ix_refresh_tokens_family_expires_at\` ON \`refresh_tokens\``);
    await queryRunner.query(`DROP TABLE \`refresh_tokens\``);
    await queryRunner.query(`DROP INDEX \`ix_audit_trail_created_at\` ON \`audit_trail\``);
    await queryRunner.query(`DROP INDEX \`ix_audit_trail_actor_created\` ON \`audit_trail\``);
    await queryRunner.query(`DROP INDEX \`ix_audit_trail_action_created\` ON \`audit_trail\``);
    await queryRunner.query(`DROP INDEX \`ix_audit_trail_resource\` ON \`audit_trail\``);
    await queryRunner.query(`DROP INDEX \`ix_audit_trail_request_id\` ON \`audit_trail\``);
    await queryRunner.query(`DROP TABLE \`audit_trail\``);
    await queryRunner.query(`DROP INDEX \`ix_audit_logs_created_at\` ON \`audit_logs\``);
    await queryRunner.query(`DROP INDEX \`ix_audit_logs_user_created\` ON \`audit_logs\``);
    await queryRunner.query(`DROP INDEX \`ix_audit_logs_status_created\` ON \`audit_logs\``);
    await queryRunner.query(`DROP INDEX \`ix_audit_logs_route_created\` ON \`audit_logs\``);
    await queryRunner.query(`DROP INDEX \`ix_audit_logs_ip_created\` ON \`audit_logs\``);
    await queryRunner.query(`DROP INDEX \`ix_audit_logs_request_id\` ON \`audit_logs\``);
    await queryRunner.query(`DROP TABLE \`audit_logs\``);
  }
}
