import type { MigrationInterface, QueryRunner } from 'typeorm';

export class IdentityAndMfa1797215216708 implements MigrationInterface {
  name = 'IdentityAndMfa1797215216708';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE \`app_settings\` (\`key\` varchar(100) NOT NULL, \`value\` text NOT NULL, \`updated_by_id\` varchar(36) NULL, \`updated_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3), PRIMARY KEY (\`key\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`notification_outbox\` (\`id\` varchar(36) NOT NULL, \`channel\` varchar(10) NOT NULL, \`template\` varchar(50) NOT NULL, \`recipient\` varchar(320) NOT NULL, \`user_id\` varchar(36) NULL, \`subject\` varchar(255) NULL, \`body\` text NULL, \`payload\` text NULL, \`status\` varchar(10) NOT NULL, \`provider\` varchar(20) NULL, \`attempts\` int NOT NULL DEFAULT '0', \`last_error\` varchar(500) NULL, \`next_attempt_at\` datetime(3) NULL, \`created_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), \`sent_at\` datetime(3) NULL, INDEX \`ix_notification_outbox_created_at\` (\`created_at\`), INDEX \`ix_notification_outbox_status_next\` (\`status\`, \`next_attempt_at\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`user_notifications\` (\`id\` varchar(36) NOT NULL, \`user_id\` varchar(36) NOT NULL, \`category\` varchar(10) NOT NULL, \`type\` varchar(60) NOT NULL, \`severity\` varchar(10) NOT NULL, \`title\` varchar(200) NOT NULL, \`body\` varchar(1000) NOT NULL, \`details\` text NULL, \`read_at\` datetime(3) NULL, \`archived_at\` datetime(3) NULL, \`created_at\` datetime(3) NOT NULL, INDEX \`ix_user_notifications_created_at\` (\`created_at\`), INDEX \`ix_user_notifications_user_created\` (\`user_id\`, \`created_at\`), INDEX \`ix_user_notifications_user_box\` (\`user_id\`, \`archived_at\`, \`read_at\`, \`created_at\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`user_identities\` (\`id\` varchar(36) NOT NULL, \`user_id\` varchar(36) NOT NULL, \`provider\` varchar(20) NOT NULL, \`subject\` varchar(255) NOT NULL, \`email\` varchar(320) NULL, \`email_verified\` tinyint NOT NULL DEFAULT 0, \`created_at\` datetime(3) NOT NULL, \`last_used_at\` datetime(3) NULL, INDEX \`ix_user_identities_user_id\` (\`user_id\`), UNIQUE INDEX \`uq_user_identities_provider_subject\` (\`provider\`, \`subject\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`oauth_states\` (\`id\` varchar(36) NOT NULL, \`state_hash\` varchar(64) NOT NULL, \`provider\` varchar(20) NOT NULL, \`code_verifier\` varchar(512) NOT NULL, \`nonce\` varchar(128) NULL, \`redirect_uri\` varchar(1024) NOT NULL, \`intent\` varchar(10) NOT NULL, \`user_id\` varchar(36) NULL, \`expires_at\` datetime(3) NOT NULL, \`used_at\` datetime(3) NULL, \`created_at\` datetime(3) NOT NULL, INDEX \`ix_oauth_states_expires_at\` (\`expires_at\`), UNIQUE INDEX \`uq_oauth_states_state_hash\` (\`state_hash\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`password_reset_tokens\` (\`id\` varchar(36) NOT NULL, \`user_id\` varchar(36) NOT NULL, \`token_hash\` varchar(64) NOT NULL, \`expires_at\` datetime(3) NOT NULL, \`used_at\` datetime(3) NULL, \`requested_ip\` varchar(64) NULL, \`created_at\` datetime(3) NOT NULL, INDEX \`ix_password_reset_tokens_expires_at\` (\`expires_at\`), INDEX \`ix_password_reset_tokens_user_id\` (\`user_id\`), UNIQUE INDEX \`uq_password_reset_tokens_hash\` (\`token_hash\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`email_verification_tokens\` (\`id\` varchar(36) NOT NULL, \`user_id\` varchar(36) NOT NULL, \`token_hash\` varchar(64) NOT NULL, \`expires_at\` datetime(3) NOT NULL, \`used_at\` datetime(3) NULL, \`requested_ip\` varchar(64) NULL, \`created_at\` datetime(3) NOT NULL, INDEX \`ix_email_verification_tokens_expires_at\` (\`expires_at\`), INDEX \`ix_email_verification_tokens_user_id\` (\`user_id\`), UNIQUE INDEX \`uq_email_verification_tokens_hash\` (\`token_hash\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`account_recovery_requests\` (\`id\` varchar(36) NOT NULL, \`user_id\` varchar(36) NOT NULL, \`status\` varchar(10) NOT NULL, \`reason\` varchar(1000) NOT NULL, \`requested_ip\` varchar(64) NULL, \`decided_by_id\` varchar(36) NULL, \`decided_at\` datetime(3) NULL, \`created_at\` datetime(3) NOT NULL, INDEX \`ix_account_recovery_requests_status_created\` (\`status\`, \`created_at\`), INDEX \`ix_account_recovery_requests_user_id\` (\`user_id\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`otp_challenges\` (\`id\` varchar(36) NOT NULL, \`user_id\` varchar(36) NOT NULL, \`session_id\` varchar(36) NULL, \`purpose\` varchar(20) NOT NULL, \`context\` varchar(20) NULL, \`channel\` varchar(10) NOT NULL, \`destination_hash\` varchar(64) NOT NULL, \`code_hash\` varchar(64) NOT NULL, \`attempts\` int NOT NULL DEFAULT '0', \`max_attempts\` int NOT NULL DEFAULT '5', \`sent_count\` int NOT NULL DEFAULT '1', \`last_sent_at\` datetime(3) NOT NULL, \`expires_at\` datetime(3) NOT NULL, \`consumed_at\` datetime(3) NULL, \`created_at\` datetime(3) NOT NULL, INDEX \`ix_otp_challenges_expires_at\` (\`expires_at\`), INDEX \`ix_otp_challenges_destination_created\` (\`destination_hash\`, \`created_at\`), INDEX \`ix_otp_challenges_session\` (\`session_id\`), INDEX \`ix_otp_challenges_user_purpose\` (\`user_id\`, \`purpose\`, \`created_at\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`mfa_sessions\` (\`id\` varchar(36) NOT NULL, \`token_hash\` varchar(64) NOT NULL, \`user_id\` varchar(36) NOT NULL, \`kind\` varchar(10) NOT NULL, \`context\` varchar(20) NULL, \`device_id_hash\` varchar(64) NULL, \`ip\` varchar(64) NULL, \`user_agent\` varchar(255) NULL, \`first_factor\` varchar(20) NOT NULL DEFAULT 'password', \`attempts\` int NOT NULL DEFAULT '0', \`expires_at\` datetime(3) NOT NULL, \`completed_at\` datetime(3) NULL, \`created_at\` datetime(3) NOT NULL, INDEX \`ix_mfa_sessions_expires_at\` (\`expires_at\`), INDEX \`ix_mfa_sessions_user_id\` (\`user_id\`), UNIQUE INDEX \`uq_mfa_sessions_token_hash\` (\`token_hash\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`user_devices\` (\`id\` varchar(36) NOT NULL, \`user_id\` varchar(36) NOT NULL, \`device_id_hash\` varchar(64) NOT NULL, \`label\` varchar(120) NOT NULL, \`last_ip\` varchar(64) NULL, \`first_seen_at\` datetime(3) NOT NULL, \`last_seen_at\` datetime(3) NOT NULL, \`trusted_until\` datetime(3) NULL, \`revoked_at\` datetime(3) NULL, INDEX \`ix_user_devices_user_last_seen\` (\`user_id\`, \`last_seen_at\`), UNIQUE INDEX \`uq_user_devices_user_device\` (\`user_id\`, \`device_id_hash\`), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`CREATE TABLE \`user_security_settings\` (\`user_id\` varchar(36) NOT NULL, \`mfa_preferences\` text NULL, \`notification_preferences\` text NULL, \`new_device_alerts\` tinyint NOT NULL DEFAULT 1, \`updated_at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3), PRIMARY KEY (\`user_id\`)) ENGINE=InnoDB`);
    await queryRunner.query(`ALTER TABLE \`users\` ADD \`phone\` varchar(20) NULL`);
    await queryRunner.query(`ALTER TABLE \`users\` ADD \`phone_verified_at\` datetime(3) NULL`);
    await queryRunner.query(`ALTER TABLE \`users\` ADD \`email_verified_at\` datetime(3) NULL DEFAULT CURRENT_TIMESTAMP(3)`);
    await queryRunner.query(`ALTER TABLE \`users\` ADD \`signup_source\` varchar(20) NOT NULL DEFAULT 'admin'`);
    await queryRunner.query(`ALTER TABLE \`users\` ADD \`approved_by_id\` varchar(36) NULL`);
    await queryRunner.query(`ALTER TABLE \`users\` ADD \`approved_at\` datetime(3) NULL`);
    await queryRunner.query(`UPDATE \`users\` SET \`email_verified_at\` = \`created_at\``);
    await queryRunner.query(`ALTER TABLE \`users\` CHANGE \`password_hash\` \`password_hash\` varchar(255) NULL`);
    await queryRunner.query(`CREATE UNIQUE INDEX \`uq_users_phone\` ON \`users\` (\`phone\`)`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX \`uq_users_phone\` ON \`users\``);
    await queryRunner.query(`ALTER TABLE \`users\` CHANGE \`password_hash\` \`password_hash\` varchar(255) NOT NULL`);
    await queryRunner.query(`ALTER TABLE \`users\` DROP COLUMN \`approved_at\``);
    await queryRunner.query(`ALTER TABLE \`users\` DROP COLUMN \`approved_by_id\``);
    await queryRunner.query(`ALTER TABLE \`users\` DROP COLUMN \`signup_source\``);
    await queryRunner.query(`ALTER TABLE \`users\` DROP COLUMN \`email_verified_at\``);
    await queryRunner.query(`ALTER TABLE \`users\` DROP COLUMN \`phone_verified_at\``);
    await queryRunner.query(`ALTER TABLE \`users\` DROP COLUMN \`phone\``);
    await queryRunner.query(`DROP TABLE \`user_security_settings\``);
    await queryRunner.query(`DROP INDEX \`uq_user_devices_user_device\` ON \`user_devices\``);
    await queryRunner.query(`DROP INDEX \`ix_user_devices_user_last_seen\` ON \`user_devices\``);
    await queryRunner.query(`DROP TABLE \`user_devices\``);
    await queryRunner.query(`DROP INDEX \`uq_mfa_sessions_token_hash\` ON \`mfa_sessions\``);
    await queryRunner.query(`DROP INDEX \`ix_mfa_sessions_user_id\` ON \`mfa_sessions\``);
    await queryRunner.query(`DROP INDEX \`ix_mfa_sessions_expires_at\` ON \`mfa_sessions\``);
    await queryRunner.query(`DROP TABLE \`mfa_sessions\``);
    await queryRunner.query(`DROP INDEX \`ix_otp_challenges_user_purpose\` ON \`otp_challenges\``);
    await queryRunner.query(`DROP INDEX \`ix_otp_challenges_session\` ON \`otp_challenges\``);
    await queryRunner.query(`DROP INDEX \`ix_otp_challenges_destination_created\` ON \`otp_challenges\``);
    await queryRunner.query(`DROP INDEX \`ix_otp_challenges_expires_at\` ON \`otp_challenges\``);
    await queryRunner.query(`DROP TABLE \`otp_challenges\``);
    await queryRunner.query(`DROP INDEX \`ix_account_recovery_requests_user_id\` ON \`account_recovery_requests\``);
    await queryRunner.query(`DROP INDEX \`ix_account_recovery_requests_status_created\` ON \`account_recovery_requests\``);
    await queryRunner.query(`DROP TABLE \`account_recovery_requests\``);
    await queryRunner.query(`DROP INDEX \`uq_email_verification_tokens_hash\` ON \`email_verification_tokens\``);
    await queryRunner.query(`DROP INDEX \`ix_email_verification_tokens_user_id\` ON \`email_verification_tokens\``);
    await queryRunner.query(`DROP INDEX \`ix_email_verification_tokens_expires_at\` ON \`email_verification_tokens\``);
    await queryRunner.query(`DROP TABLE \`email_verification_tokens\``);
    await queryRunner.query(`DROP INDEX \`uq_password_reset_tokens_hash\` ON \`password_reset_tokens\``);
    await queryRunner.query(`DROP INDEX \`ix_password_reset_tokens_user_id\` ON \`password_reset_tokens\``);
    await queryRunner.query(`DROP INDEX \`ix_password_reset_tokens_expires_at\` ON \`password_reset_tokens\``);
    await queryRunner.query(`DROP TABLE \`password_reset_tokens\``);
    await queryRunner.query(`DROP INDEX \`uq_oauth_states_state_hash\` ON \`oauth_states\``);
    await queryRunner.query(`DROP INDEX \`ix_oauth_states_expires_at\` ON \`oauth_states\``);
    await queryRunner.query(`DROP TABLE \`oauth_states\``);
    await queryRunner.query(`DROP INDEX \`uq_user_identities_provider_subject\` ON \`user_identities\``);
    await queryRunner.query(`DROP INDEX \`ix_user_identities_user_id\` ON \`user_identities\``);
    await queryRunner.query(`DROP TABLE \`user_identities\``);
    await queryRunner.query(`DROP INDEX \`ix_user_notifications_user_box\` ON \`user_notifications\``);
    await queryRunner.query(`DROP INDEX \`ix_user_notifications_user_created\` ON \`user_notifications\``);
    await queryRunner.query(`DROP INDEX \`ix_user_notifications_created_at\` ON \`user_notifications\``);
    await queryRunner.query(`DROP TABLE \`user_notifications\``);
    await queryRunner.query(`DROP INDEX \`ix_notification_outbox_status_next\` ON \`notification_outbox\``);
    await queryRunner.query(`DROP INDEX \`ix_notification_outbox_created_at\` ON \`notification_outbox\``);
    await queryRunner.query(`DROP TABLE \`notification_outbox\``);
    await queryRunner.query(`DROP TABLE \`app_settings\``);
  }
}
