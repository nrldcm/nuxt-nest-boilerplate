import { StandardSchemaValidationPipe, VersioningType, type INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { RequestAuditService } from './audit/request-audit.service.js';
import { RESPONSE_KEY_HEADER, responseEncryptionMiddleware } from './common/crypto/response-encryption.middleware.js';
import { SIGNATURE_HEADERS, captureRawBody, requestSigningMiddleware } from './common/crypto/request-signing.js';
import { ssoDirectAccess } from './sso/sso-direct-access.js';
import { AllExceptionsFilter } from './common/http/all-exceptions.filter.js';
import { requestContextMiddleware } from './common/request-context.js';
import { MaintenanceService } from './settings/maintenance.service.js';
import type { Env } from './config/env.js';
import { METRICS_SECURITY_SCHEME } from './metrics/metrics.controller.js';

export const DOCS_PATH = 'docs';

const apiHelmet = helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"] },
  },
  crossOriginResourcePolicy: { policy: 'same-origin' },
  referrerPolicy: { policy: 'no-referrer' },
  strictTransportSecurity: { maxAge: 31_536_000, includeSubDomains: true, preload: true },
});

const docsHelmet = helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'self'"],
      objectSrc: ["'none'"],
    },
  },
  referrerPolicy: { policy: 'no-referrer' },
});

function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  const isDocs = req.path === `/${DOCS_PATH}` || req.path.startsWith(`/${DOCS_PATH}/`) || req.path.startsWith(`/${DOCS_PATH}-`);
  if (!isDocs) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
  }
  (isDocs ? docsHelmet : apiHelmet)(req, res, next);
}

/** Everything main.ts applies, shared with the e2e tests. */
export function configureApp(app: NestExpressApplication, config: Env): void {
  app.set('trust proxy', config.TRUST_PROXY > 0 ? config.TRUST_PROXY : false);
  app.disable('x-powered-by');
  app.set('query parser', 'simple');
  app.use(requestContextMiddleware);
  app.use(app.get(RequestAuditService).middleware());
  app.use(securityHeaders);
  app.enableCors({
    origin: config.CORS_ORIGINS.length > 0 ? config.CORS_ORIGINS : false,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Request-Id', 'X-Device-Id', 'X-Step-Up', RESPONSE_KEY_HEADER, ...SIGNATURE_HEADERS],
    exposedHeaders: ['X-Request-Id', 'Retry-After'],
    credentials: false,
    maxAge: 600,
  });
  const directAccess = ssoDirectAccess(config);
  app.use(responseEncryptionMiddleware(config.RESPONSE_ENCRYPTION, directAccess));
  // Nest's typings omit `verify` (it is reserved for `rawBody`), but the adapter forwards it to body-parser.
  const jsonParserOptions = { limit: config.BODY_LIMIT, strict: true, verify: captureRawBody };
  app.useBodyParser('json', jsonParserOptions);
  app.use(requestSigningMiddleware({ mode: config.REQUEST_SIGNING, keys: config.REQUEST_SIGNING_KEYS, bypass: directAccess }));

  app.use(app.get(MaintenanceService).middleware());

  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableShutdownHooks();

  if (config.SWAGGER_ENABLED) setupSwagger(app);
}

export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const documentConfig = new DocumentBuilder()
    .setTitle('NestJS RBAC + PBAC + ABAC API')
    .setDescription(
      [
        'User management with layered access control:',
        '',
        '- **RBAC**: roles carry permission grants.',
        '- **PBAC**: allow/deny policies; any matching deny overrides every grant.',
        '- **ABAC**: grants and policies may carry conditions over `subject.*`, `resource.*` and `env.*` attributes.',
        '',
        'Sign in with `POST /api/v1/auth/login`, then authorize with the access token. The permission each',
        'route needs is listed in its 403 response and in the `x-required-permission` extension.',
        '',
        '**Response encryption.** When a request carries the `X-Response-Key` header (a base64url P-256 public JWK),',
        'the response body, errors included, is a JWE (`Content-Type: application/jose`, ECDH-ES + A256GCM)',
        'instead of JSON, and the examples below show the decrypted JSON. The header is optional unless the server runs with',
        '`RESPONSE_ENCRYPTION=required`, in which case this UI cannot call `/api/v1` routes. An invalid or missing required key',
        'is answered with a plain `400` (`invalid_response_key` / `response_key_required`).',
        'See `docs/response-encryption.md` for the contract.',
        '',
        '**Request signing.** With `REQUEST_SIGNING=required`, every `/api/v1` request must carry `X-Signature-Key-Id`,',
        '`X-Signature-Timestamp`, `X-Signature-Nonce` and `X-Signature` (HMAC-SHA256 over the method, path and query,',
        'timestamp, nonce, request id, response key and body hash); anything else gets `401` with `errorCode: invalid_signature`.',
        'The headers are optional otherwise, and this UI cannot sign requests, so it cannot call `/api/v1` routes while signing is required.',
        'See `docs/request-signing.md` for the contract.',
      ].join('\n'),
    )
    .setVersion('1.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' })
    .addBearerAuth({ type: 'http', scheme: 'bearer', description: 'METRICS_TOKEN' }, METRICS_SECURITY_SCHEME)
    .build();

  const document = SwaggerModule.createDocument(app, documentConfig, {
    operationIdFactory: (controller, method) => `${controller.replace(/Controller$/, '')}_${method}`,
  });
  addResponseKeyParameter(document);
  addSignatureParameters(document);
  return document;
}

const RESPONSE_KEY_PARAMETER = 'ResponseKey';

function addResponseKeyParameter(document: OpenAPIObject): void {
  document.components ??= {};
  document.components.parameters = {
    ...document.components.parameters,
    [RESPONSE_KEY_PARAMETER]: {
      name: RESPONSE_KEY_HEADER,
      in: 'header',
      required: false,
      description:
        'Base64url (no padding) of a P-256 public JWK `{"kty":"EC","crv":"P-256","x":"…","y":"…","kid":"…"}`. ' +
        'When present, the response body is returned as an `application/jose` JWE encrypted to this key.',
      schema: { type: 'string', maxLength: 1024 },
    },
  };
  for (const [path, operations] of Object.entries(document.paths)) {
    if (!path.startsWith('/api/v1/')) continue;
    for (const operation of Object.values(operations as Record<string, { parameters?: unknown[] } | undefined>)) {
      if (typeof operation !== 'object' || operation === null || Array.isArray(operation)) continue;
      operation.parameters = [...(operation.parameters ?? []), { $ref: `#/components/parameters/${RESPONSE_KEY_PARAMETER}` }];
    }
  }
}

const SIGNATURE_PARAMETERS: Record<string, { name: string; description: string; schema: Record<string, unknown> }> = {
  SignatureKeyId: {
    name: SIGNATURE_HEADERS[0],
    description: 'Id of the signing key. Required only when the server runs with `REQUEST_SIGNING=required`.',
    schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,32}$' },
  },
  SignatureTimestamp: {
    name: SIGNATURE_HEADERS[1],
    description: 'Unix time in seconds; must be within 30 s of the server clock. Required only when `REQUEST_SIGNING=required`.',
    schema: { type: 'string', pattern: '^\\d{1,12}$' },
  },
  SignatureNonce: {
    name: SIGNATURE_HEADERS[2],
    description: 'base64url of 16 random bytes, unique per request. Required only when `REQUEST_SIGNING=required`.',
    schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{22}$' },
  },
  Signature: {
    name: SIGNATURE_HEADERS[3],
    description: 'base64url (no padding) of HMAC-SHA256 over the canonical request string. Required only when `REQUEST_SIGNING=required`.',
    schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' },
  },
};

function addSignatureParameters(document: OpenAPIObject): void {
  document.components ??= {};
  document.components.parameters = {
    ...document.components.parameters,
    ...Object.fromEntries(Object.entries(SIGNATURE_PARAMETERS).map(([id, parameter]) => [id, { ...parameter, in: 'header', required: false }])),
  };
  for (const [path, operations] of Object.entries(document.paths)) {
    if (!path.startsWith('/api/v1/')) continue;
    for (const operation of Object.values(operations as Record<string, { parameters?: unknown[] } | undefined>)) {
      if (typeof operation !== 'object' || operation === null || Array.isArray(operation)) continue;
      operation.parameters = [
        ...(operation.parameters ?? []),
        ...Object.keys(SIGNATURE_PARAMETERS).map((id) => ({ $ref: `#/components/parameters/${id}` })),
      ];
    }
  }
}

export function setupSwagger(app: NestExpressApplication): void {
  SwaggerModule.setup(DOCS_PATH, app, buildOpenApiDocument(app), {
    jsonDocumentUrl: `${DOCS_PATH}/openapi.json`,
    customSiteTitle: 'RBAC + PBAC + ABAC API',
    swaggerOptions: { persistAuthorization: false, displayRequestDuration: true, tryItOutEnabled: true },
  });
}

