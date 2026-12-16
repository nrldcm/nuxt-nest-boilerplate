import { ADMIN, bearer, createTestApp, type TestApp } from '../app.js';
import { adminToken } from './helpers.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('platform', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  describe('security headers', () => {
    it('sends a locked-down header set on API responses', async () => {
      const res = await t.http().get('/api/health').expect(200);
      expect(res.headers['content-security-policy']).toContain(
        "default-src 'none'",
      );
      expect(res.headers['content-security-policy']).toContain(
        "frame-ancestors 'none'",
      );
      expect(res.headers['strict-transport-security']).toContain(
        'max-age=31536000',
      );
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBeDefined();
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.headers['cross-origin-resource-policy']).toBe('same-origin');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['x-powered-by']).toBeUndefined();
    });

    it('relaxes the CSP only for the docs UI', async () => {
      const res = await t.http().get('/docs/').expect(200);
      expect(res.headers['content-security-policy']).toContain(
        "script-src 'self'",
      );
      expect(res.headers['content-security-policy']).not.toContain(
        'unsafe-eval',
      );
    });
  });

  describe('request ids', () => {
    it('echoes a well-formed X-Request-Id', async () => {
      const res = await t
        .http()
        .get('/api/health')
        .set('X-Request-Id', 'client-req-12345')
        .expect(200);
      expect(res.headers['x-request-id']).toBe('client-req-12345');
    });

    it('replaces missing or unsafe ids with a UUID', async () => {
      const missing = await t.http().get('/api/health').expect(200);
      expect(missing.headers['x-request-id']).toMatch(UUID);
      const unsafe = await t
        .http()
        .get('/api/health')
        .set('X-Request-Id', 'bad id <script>')
        .expect(200);
      expect(unsafe.headers['x-request-id']).toMatch(UUID);
    });

    it('puts the request id in error bodies', async () => {
      const res = await t
        .http()
        .get('/api/v1/nowhere')
        .set('X-Request-Id', 'client-req-404xx')
        .expect(404);
      expect(res.body).toMatchObject({
        statusCode: 404,
        error: 'Not Found',
        requestId: 'client-req-404xx',
      });
      expect(res.body.timestamp).toEqual(expect.any(String));
    });
  });

  describe('CORS', () => {
    it('does not allow unknown origins', async () => {
      const simple = await t
        .http()
        .get('/api/health')
        .set('Origin', 'https://evil.example');
      expect(simple.headers['access-control-allow-origin']).toBeUndefined();
      const preflight = await t
        .http()
        .options('/api/v1/users')
        .set('Origin', 'https://evil.example')
        .set('Access-Control-Request-Method', 'DELETE');
      expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
      expect(
        preflight.headers['access-control-allow-credentials'],
      ).toBeUndefined();
    });
  });

  describe('request bodies and errors', () => {
    it('rejects bodies over the limit with 413', async () => {
      const res = await t
        .http()
        .post('/api/v1/auth/login')
        .set('Content-Type', 'application/json')
        .send(
          JSON.stringify({ email: ADMIN.email, password: 'x'.repeat(200_000) }),
        )
        .expect(413);
      expect(res.body).toMatchObject({
        statusCode: 413,
        message: 'Request body too large',
      });
    });

    it('rejects malformed JSON without echoing the parser error', async () => {
      const res = await t
        .http()
        .post('/api/v1/auth/login')
        .set('Content-Type', 'application/json')
        .send('{"email": oops')
        .expect(400);
      expect(res.body).toMatchObject({
        statusCode: 400,
        message: 'Malformed JSON body',
      });
      expect(JSON.stringify(res.body)).not.toMatch(
        /Unexpected token|position/i,
      );
    });

    it('rejects malformed percent-encoding in the path', async () => {
      const token = await adminToken(t);
      const res = await t
        .http()
        .get('/api/v1/users/%E0%A4%A')
        .set(bearer(token))
        .expect(400);
      expect(res.body).toMatchObject({
        statusCode: 400,
        message: 'Malformed request URI',
      });
    });

    it('answers unknown routes with a JSON 404', async () => {
      const res = await t.http().get('/api/v1/definitely/not/here').expect(404);
      expect(res.headers['content-type']).toContain('application/json');
      expect(res.body.statusCode).toBe(404);
    });

    it('requires authentication by default', async () => {
      for (const path of [
        '/api/v1/users',
        '/api/v1/roles',
        '/api/v1/policies',
        '/api/v1/audit-trail',
        '/api/v1/audit-logs',
        '/api/v1/permissions',
      ]) {
        await t.http().get(path).expect(401);
      }
    });

    it('uses URI versioning', async () => {
      await t.http().get('/api/v2/users').expect(404);
      await t.http().get('/users').expect(404);
    });
  });

  describe('OpenAPI', () => {
    it('serves the Swagger UI', async () => {
      const res = await t.http().get('/docs/').expect(200);
      expect(res.text).toContain('swagger');
    });

    it('documents every route with a summary, responses and security', async () => {
      const res = await t.http().get('/docs/openapi.json').expect(200);
      const document = res.body as {
        paths: Record<
          string,
          Record<
            string,
            {
              summary?: string;
              responses?: Record<string, unknown>;
              security?: unknown[];
              tags?: string[];
            }
          >
        >;
        components: {
          securitySchemes: Record<string, unknown>;
          schemas: Record<string, unknown>;
        };
      };
      const expected: [string, string][] = [
        ['post', '/api/v1/auth/login'],
        ['post', '/api/v1/auth/refresh'],
        ['post', '/api/v1/auth/logout'],
        ['post', '/api/v1/auth/logout-all'],
        ['get', '/api/v1/auth/me'],
        ['post', '/api/v1/auth/change-password'],
        ['get', '/api/v1/auth/mfa'],
        ['delete', '/api/v1/auth/mfa'],
        ['post', '/api/v1/auth/mfa/enroll'],
        ['post', '/api/v1/auth/mfa/confirm'],
        ['post', '/api/v1/auth/mfa/recovery-codes'],
        ['get', '/api/v1/users'],
        ['get', '/api/v1/users/assignable-roles'],
        ['post', '/api/v1/users'],
        ['get', '/api/v1/users/{id}'],
        ['patch', '/api/v1/users/{id}'],
        ['delete', '/api/v1/users/{id}'],
        ['patch', '/api/v1/users/{id}/status'],
        ['post', '/api/v1/users/{id}/unlock'],
        ['delete', '/api/v1/users/{id}/sessions'],
        ['put', '/api/v1/users/{id}/roles'],
        ['post', '/api/v1/users/{id}/reset-password'],
        ['get', '/api/v1/roles'],
        ['post', '/api/v1/roles'],
        ['get', '/api/v1/roles/{id}'],
        ['patch', '/api/v1/roles/{id}'],
        ['delete', '/api/v1/roles/{id}'],
        ['put', '/api/v1/roles/{id}/grants'],
        ['get', '/api/v1/permissions'],
        ['get', '/api/v1/policies'],
        ['post', '/api/v1/policies'],
        ['get', '/api/v1/policies/attributes'],
        ['post', '/api/v1/policies/simulate'],
        ['get', '/api/v1/policies/{id}'],
        ['patch', '/api/v1/policies/{id}'],
        ['delete', '/api/v1/policies/{id}'],
        ['get', '/api/v1/audit-trail'],
        ['get', '/api/v1/audit-trail/changes'],
        ['get', '/api/v1/audit-trail/filters'],
        ['get', '/api/v1/audit-trail/{id}'],
        ['get', '/api/v1/audit-logs'],
        ['get', '/api/v1/audit-logs/retention'],
        ['get', '/api/v1/audit-logs/summary'],
        ['get', '/api/v1/audit-logs/{id}'],
        ['get', '/api/metrics'],
        ['get', '/api/health'],
        ['get', '/api/health/ready'],
        ['get', '/api/v1/settings'],
        ['put', '/api/v1/settings'],
        ['put', '/api/v1/settings/retention'],
        ['get', '/api/v1/status'],
        ['get', '/api/v1/notifications'],
        ['get', '/api/v1/notifications/counts'],
        ['post', '/api/v1/notifications/read-all'],
        ['post', '/api/v1/notifications/archive-read'],
        ['post', '/api/v1/notifications/bulk'],
        ['get', '/api/v1/notifications/{id}'],
        ['patch', '/api/v1/notifications/{id}'],
        ['delete', '/api/v1/notifications/{id}'],
        ['get', '/api/v1/dev/outbox'],
        ['post', '/api/v1/auth/mfa/challenge'],
        ['post', '/api/v1/auth/mfa/verify'],
        ['post', '/api/v1/auth/step-up/start'],
        ['post', '/api/v1/auth/step-up/verify'],
        ['post', '/api/v1/auth/step-up/challenge'],
        ['get', '/api/v1/auth/devices'],
        ['delete', '/api/v1/auth/devices/{id}'],
        ['patch', '/api/v1/auth/devices/{id}'],
        ['get', '/api/v1/auth/sessions'],
        ['post', '/api/v1/auth/sessions/heartbeat'],
        ['post', '/api/v1/auth/sessions/revoke-others'],
        ['delete', '/api/v1/auth/sessions/{id}'],
        ['get', '/api/v1/users/{id}/sessions'],
        ['delete', '/api/v1/users/{id}/sessions/{sid}'],
        ['get', '/api/v1/auth/security-settings'],
        ['put', '/api/v1/auth/security-settings'],
        ['post', '/api/v1/auth/phone'],
        ['post', '/api/v1/auth/phone/verify'],
        ['post', '/api/v1/auth/email/verify'],
        ['post', '/api/v1/auth/email/resend-verification'],
        ['get', '/api/v1/users/recovery-requests'],
        ['post', '/api/v1/users/recovery-requests/{id}/approve'],
        ['post', '/api/v1/users/recovery-requests/{id}/reject'],
        ['post', '/api/v1/users/{id}/approve'],
        ['post', '/api/v1/users/{id}/reject'],
        ['post', '/api/v1/auth/signup'],
        ['post', '/api/v1/auth/password/forgot'],
        ['post', '/api/v1/auth/password/reset'],
        ['post', '/api/v1/auth/recovery/request'],
        ['get', '/api/v1/auth/oauth/providers'],
        ['post', '/api/v1/auth/oauth/{provider}/start'],
        ['post', '/api/v1/auth/oauth/{provider}/callback'],
        ['get', '/api/v1/auth/identities'],
        ['delete', '/api/v1/auth/identities/{id}'],
        ['get', '/api/v1/system/status'],
        ['get', '/api/v1/system/config'],
        ['put', '/api/v1/system/config'],
        ['get', '/api/v1/system/config/versions'],
        ['get', '/api/v1/system/config/versions/{id}'],
        ['get', '/api/v1/system/config/versions/{id}/diff'],
        ['post', '/api/v1/system/config/versions/{id}/restore'],
        ['post', '/api/v1/system/config/versions/{id}/approve'],
        ['post', '/api/v1/system/config/versions/{id}/reject'],
        ['get', '/api/v1/system/instances'],
        ['post', '/api/v1/system/restart'],
        ['get', '/api/v1/system/activities'],
        ['post', '/api/v1/system/activities'],
        ['post', '/api/v1/system/activities/preview'],
        ['get', '/api/v1/system/activities/{id}'],
        ['patch', '/api/v1/system/activities/{id}'],
        ['post', '/api/v1/system/activities/{id}/cancel'],
        ['post', '/api/v1/system/activities/{id}/approve'],
        ['get', '/api/v1/auth/passkeys'],
        ['post', '/api/v1/auth/passkeys/register/options'],
        ['post', '/api/v1/auth/passkeys/register/verify'],
        ['patch', '/api/v1/auth/passkeys/{id}'],
        ['delete', '/api/v1/auth/passkeys/{id}'],
        ['post', '/api/v1/auth/passkey/options'],
        ['post', '/api/v1/auth/passkey/login'],
        ['post', '/api/v1/auth/mfa/passkey/options'],
        ['post', '/api/v1/auth/mfa/passkey/verify'],
        ['post', '/api/v1/auth/step-up/passkey/options'],
        ['post', '/api/v1/auth/step-up/passkey/verify'],
        ['post', '/api/v1/auth/mfa/approve/start'],
        ['post', '/api/v1/auth/mfa/approve/status'],
        ['post', '/api/v1/auth/step-up/approve/start'],
        ['post', '/api/v1/auth/step-up/approve/status'],
        ['get', '/api/v1/auth/approvals/pending'],
        ['post', '/api/v1/auth/approvals/{id}/approve'],
        ['post', '/api/v1/auth/approvals/{id}/deny'],
        ['post', '/api/v1/auth/approvals/{id}/block'],
        ['post', '/api/v1/auth/devices/{id}/block'],
        ['delete', '/api/v1/auth/devices/{id}/block'],
        ['delete', '/api/v1/auth/devices/{id}/trust'],
        ['put', '/api/v1/auth/in-app-authenticator'],
        ['get', '/api/v1/auth/in-app-authenticator/code'],
        ['post', '/api/v1/auth/email/change'],
        ['post', '/api/v1/auth/email/change/verify'],
        ['get', '/api/v1/sso/clients'],
        ['post', '/api/v1/sso/clients'],
        ['get', '/api/v1/sso/clients/{id}'],
        ['patch', '/api/v1/sso/clients/{id}'],
        ['delete', '/api/v1/sso/clients/{id}'],
        ['post', '/api/v1/sso/clients/{id}/rotate-secret'],
        ['get', '/api/v1/sso/metadata'],
        ['get', '/api/v1/sso/jwks'],
        ['post', '/api/v1/sso/authorize/check'],
        ['post', '/api/v1/sso/authorize'],
        ['post', '/api/v1/sso/token'],
        ['post', '/api/v1/sso/userinfo'],
        ['post', '/api/v1/sso/revoke'],
        ['post', '/api/v1/sso/end-session'],
        ['post', '/api/v1/sso/notifications'],
      ];
      for (const [method, path] of expected) {
        expect(
          document.paths[path]?.[method],
          `${method.toUpperCase()} ${path}`,
        ).toBeDefined();
      }
      const operations = Object.entries(document.paths).flatMap(
        ([path, methods]) =>
          Object.entries(methods).map(([method, op]) => ({
            id: `${method.toUpperCase()} ${path}`,
            op,
          })),
      );
      expect(operations).toHaveLength(expected.length);
      for (const { id, op } of operations) {
        expect(op.summary, `${id} summary`).toBeTruthy();
        expect(
          Object.keys(op.responses ?? {}).length,
          `${id} responses`,
        ).toBeGreaterThan(0);
        expect(op.tags?.length, `${id} tags`).toBeGreaterThan(0);
      }
      const publicOps = new Set([
        'POST /api/v1/auth/login',
        'POST /api/v1/auth/refresh',
        'POST /api/v1/auth/logout',
        'GET /api/health',
        'GET /api/health/ready',
        'GET /api/v1/status',
        'POST /api/v1/auth/mfa/challenge',
        'POST /api/v1/auth/mfa/verify',
        'POST /api/v1/auth/passkey/options',
        'POST /api/v1/auth/passkey/login',
        'POST /api/v1/auth/mfa/passkey/options',
        'POST /api/v1/auth/mfa/passkey/verify',
        'POST /api/v1/auth/mfa/approve/start',
        'POST /api/v1/auth/mfa/approve/status',
        'POST /api/v1/auth/email/verify',
        'POST /api/v1/auth/signup',
        'POST /api/v1/auth/password/forgot',
        'POST /api/v1/auth/password/reset',
        'POST /api/v1/auth/recovery/request',
        'GET /api/v1/auth/oauth/providers',
        'POST /api/v1/auth/oauth/{provider}/callback',
        'GET /api/v1/sso/metadata',
        'GET /api/v1/sso/jwks',
        'POST /api/v1/sso/authorize/check',
        'POST /api/v1/sso/token',
        'POST /api/v1/sso/userinfo',
        'POST /api/v1/sso/revoke',
        'POST /api/v1/sso/end-session',
        'POST /api/v1/sso/notifications',
      ]);
      for (const { id, op } of operations) {
        if (!publicOps.has(id))
          expect(op.security?.length, `${id} security`).toBeGreaterThan(0);
      }
      expect(Object.keys(document.components.securitySchemes)).toEqual(
        expect.arrayContaining(['bearer', 'metrics']),
      );
      expect(Object.keys(document.components.schemas)).toEqual(
        expect.arrayContaining([
          'ErrorResponse',
          'User',
          'UserPage',
          'Role',
          'Policy',
          'Condition',
          'AuditTrailEntry',
          'AuditLog',
          'AuditLogsSummary',
        ]),
      );
    });
  });

  describe('metrics', () => {
    it('exposes Prometheus metrics for the traffic served', async () => {
      const token = await adminToken(t);
      await t.http().get('/api/v1/auth/me').set(bearer(token)).expect(200);
      const res = await t.http().get('/api/metrics').expect(200);
      expect(res.headers['content-type']).toContain('text/plain');
      expect(res.text).toContain('# TYPE http_requests_total counter');
      expect(res.text).toMatch(
        /http_requests_total\{method="GET",route="\/api\/v1\/auth\/me",status="200"\} \d+/,
      );
      expect(res.text).toMatch(
        /http_request_duration_seconds_bucket\{method="GET",route="\/api\/v1\/auth\/me",le="\+Inf"\} \d+/,
      );
      expect(res.text).toContain('process_resident_memory_bytes');
      expect(res.text).not.toContain(token);
    });
  });
});
