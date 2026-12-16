import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SsoProvider1797228636597 implements MigrationInterface {
  name = 'SsoProvider1797228636597';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "sso_clients" ("id" character varying(36) NOT NULL, "client_id" character varying(64) NOT NULL, "name" character varying(100) NOT NULL, "type" character varying(20) NOT NULL, "secret_hash" character varying(64), "redirect_uris" text NOT NULL, "post_logout_redirect_uris" text NOT NULL, "allowed_scopes" text NOT NULL, "enabled" boolean NOT NULL DEFAULT true, "created_by_id" character varying(36), "secret_rotated_at" TIMESTAMP(3) WITH TIME ZONE, "created_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT now(), "row_version" integer NOT NULL, CONSTRAINT "PK_cfd4f69040f6082c7608e68f3aa" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_sso_clients_client_id" ON "sso_clients"  ("client_id") `);
    await queryRunner.query(`CREATE TABLE "sso_authorization_codes" ("id" character varying(36) NOT NULL, "code_hash" character varying(64) NOT NULL, "client_id" character varying(64) NOT NULL, "user_id" character varying(36) NOT NULL, "session_id" character varying(36), "redirect_uri" character varying(1024) NOT NULL, "code_challenge" character varying(64) NOT NULL, "nonce" character varying(255), "scope" character varying(512) NOT NULL, "auth_time" TIMESTAMP(3) WITH TIME ZONE NOT NULL, "auth_method" character varying(20) NOT NULL, "mfa_method" character varying(10), "expires_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL, "used_at" TIMESTAMP(3) WITH TIME ZONE, "issued_session_id" character varying(36), "created_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL, CONSTRAINT "PK_39007dc55f2fabeb8a824105668" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "ix_sso_authorization_codes_expires_at" ON "sso_authorization_codes"  ("expires_at") `);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_sso_authorization_codes_code_hash" ON "sso_authorization_codes"  ("code_hash") `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."uq_sso_authorization_codes_code_hash"`);
    await queryRunner.query(`DROP INDEX "public"."ix_sso_authorization_codes_expires_at"`);
    await queryRunner.query(`DROP TABLE "sso_authorization_codes"`);
    await queryRunner.query(`DROP INDEX "public"."uq_sso_clients_client_id"`);
    await queryRunner.query(`DROP TABLE "sso_clients"`);
  }
}
