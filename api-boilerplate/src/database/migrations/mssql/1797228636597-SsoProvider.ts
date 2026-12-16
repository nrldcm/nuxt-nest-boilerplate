import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SsoProvider1797228636597 implements MigrationInterface {
  name = 'SsoProvider1797228636597';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "sso_clients" ("id" varchar(36) NOT NULL, "client_id" nvarchar(64) NOT NULL, "name" nvarchar(100) NOT NULL, "type" nvarchar(20) NOT NULL, "secret_hash" nvarchar(64), "redirect_uris" nvarchar(MAX) NOT NULL, "post_logout_redirect_uris" nvarchar(MAX) NOT NULL, "allowed_scopes" nvarchar(MAX) NOT NULL, "enabled" bit NOT NULL CONSTRAINT "DF_e3ca2de40c7db18a16d2fc81b4b" DEFAULT 1, "created_by_id" varchar(36), "secret_rotated_at" datetime2(3), "created_at" datetime2(3) NOT NULL CONSTRAINT "DF_a92213e9d6cbcaf6a0b1ae57346" DEFAULT getdate(), "updated_at" datetime2(3) NOT NULL CONSTRAINT "DF_e17484e79922518386263e5bae8" DEFAULT getdate(), "row_version" int NOT NULL, CONSTRAINT "PK_cfd4f69040f6082c7608e68f3aa" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_sso_clients_client_id" ON "sso_clients" ("client_id") `);
    await queryRunner.query(`CREATE TABLE "sso_authorization_codes" ("id" varchar(36) NOT NULL, "code_hash" nvarchar(64) NOT NULL, "client_id" nvarchar(64) NOT NULL, "user_id" varchar(36) NOT NULL, "session_id" nvarchar(36), "redirect_uri" nvarchar(1024) NOT NULL, "code_challenge" nvarchar(64) NOT NULL, "nonce" nvarchar(255), "scope" nvarchar(512) NOT NULL, "auth_time" datetime2(3) NOT NULL, "auth_method" nvarchar(20) NOT NULL, "mfa_method" nvarchar(10), "expires_at" datetime2(3) NOT NULL, "used_at" datetime2(3), "issued_session_id" nvarchar(36), "created_at" datetime2(3) NOT NULL, CONSTRAINT "PK_39007dc55f2fabeb8a824105668" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "ix_sso_authorization_codes_expires_at" ON "sso_authorization_codes" ("expires_at") `);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_sso_authorization_codes_code_hash" ON "sso_authorization_codes" ("code_hash") `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "uq_sso_authorization_codes_code_hash" ON "sso_authorization_codes"`);
    await queryRunner.query(`DROP INDEX "ix_sso_authorization_codes_expires_at" ON "sso_authorization_codes"`);
    await queryRunner.query(`DROP TABLE "sso_authorization_codes"`);
    await queryRunner.query(`DROP INDEX "uq_sso_clients_client_id" ON "sso_clients"`);
    await queryRunner.query(`DROP TABLE "sso_clients"`);
  }
}
