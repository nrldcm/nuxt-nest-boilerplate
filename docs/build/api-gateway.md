# Use the API as a gateway for your microservices

Do you have small services (orders, billing, reports) that talk over RPC? Put this API in front of them. People sign in here once, and your services stay private behind it.

```
Browser -> web server -> this API (the gateway) -> orders service
                                                -> billing service
```

| The gateway does this, already built in | Your service does this |
| --- | --- |
| Sign-in, two-step verification, sessions | Its own business rules |
| Permissions and access policies | Checks the signed pass of every call |
| Rate limits, request ids, error format | Validates its own input |
| Audit of who did what | Its own database |

You need three things: a **private network**, a **signed pass** on every call, and a **time limit** on every call. This page shows all three with one example: an orders service.

> **What was checked.** The signed pass below was run against this project. The RPC parts follow the [NestJS microservices documentation](https://docs.nestjs.com/microservices/basics) for version 12, but `@nestjs/microservices` is not installed in this project, so run the [checks at the end](#check-that-it-is-safe) yourself.

## The rules that keep it safe

1. **Services are never public.** Only the gateway can reach them: a private network, no published ports, a firewall rule.
2. **A private network is not enough.** Every call carries a signed pass that says who asks, for which service and for which action. A service refuses a call without a valid one.
3. **Never send the person's access token to a service.** It would work on every route of this API. The pass works for one service, one action and 30 seconds.
4. **Only the gateway can make passes.** It signs with a private key. Services get the public key, which can only check. A hacked service cannot pretend to be someone else.
5. **Check permissions twice:** the route in the gateway, and the action in the service.
6. **Encrypt the connection** with TLS when it leaves one machine.
7. **Set a time limit** on every call, or one slow service can block the gateway.
8. **Do not pass service errors to people.** Log them, and answer with a plain message.

## 1. Install the package

In `api-boilerplate`, and in your service:

```bash
npm install @nestjs/microservices
```

TCP needs nothing else. Other transports (NATS, Redis, Kafka, RabbitMQ, gRPC) need one more package each: see the NestJS page of that transport.

## 2. Make the key pair

Save this as `make-keys.mjs`, run `node make-keys.mjs` once for each environment, and then delete the file:

```js
import { generateKeyPairSync } from 'node:crypto';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const line = (key, type) => Buffer.from(key.export({ type, format: 'pem' })).toString('base64');
console.log('Gateway only:   SERVICE_PASS_PRIVATE_KEY=' + line(privateKey, 'pkcs8'));
console.log('Every service:  SERVICE_PASS_PUBLIC_KEY=' + line(publicKey, 'spki'));
```

The private key goes only in the gateway's environment. Treat it like a password.

A new setting of the API also goes in its schema, in `.env.example` and in the settings list. [`AGENTS.md`](../../AGENTS.md#rules-for-the-api) names the files.

## 3. The gateway: sign a pass and call the service

`api-boilerplate/src/orders/service-pass.ts`

```ts
import { createPrivateKey } from 'node:crypto';
import { JwtSigner } from '@nestjs/authentication';
import type { AuthUser } from '../auth/auth-user.js';

const signers = new Map<string, JwtSigner>();

/** A pass for one call: who asks, for which service, for which action. It lives 30 seconds. */
export function servicePass(user: AuthUser, service: string, action: string, requestId: string): string {
  let signer = signers.get(service);
  if (!signer) {
    const pem = Buffer.from(process.env.SERVICE_PASS_PRIVATE_KEY ?? '', 'base64').toString();
    signer = new JwtSigner({ key: createPrivateKey(pem), alg: 'ES256', issuer: 'gateway', audience: service, type: 'service-pass+jwt', ttl: '30s' });
    signers.set(service, signer);
  }
  return signer.sign({ sub: user.id, act: action, rid: requestId });
}
```

`api-boilerplate/src/orders/orders.service.ts`

```ts
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout, TimeoutError } from 'rxjs';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiException } from '../common/http/api-exception.js';
import { currentRequest } from '../common/request-context.js';
import { servicePass } from './service-pass.js';

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(@Inject('ORDERS_SERVICE') private readonly client: ClientProxy) {}

  list(user: AuthUser, query: { page: number }) {
    return this.call(user, 'orders.list', query);
  }

  private async call(user: AuthUser, action: string, data: unknown): Promise<unknown> {
    const requestId = currentRequest()?.requestId ?? '';
    const pass = servicePass(user, 'orders', action, requestId);
    try {
      return await firstValueFrom(this.client.send(action, { pass, data }).pipe(timeout(5000)));
    } catch (error) {
      this.logger.error(`${action} failed (request ${requestId})`, error instanceof Error ? error.stack : JSON.stringify(error));
      if (error instanceof TimeoutError) throw new ApiException(504, 'service_timeout', 'This is taking too long. Try again in a moment.');
      throw new ApiException(502, 'service_unavailable', 'This is not available right now. Try again in a moment.');
    }
  }
}
```

`api-boilerplate/src/orders/orders.controller.ts`

```ts
import { Controller, Get, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { RequirePermission } from '../access-control/access.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { OrdersService } from './orders.service.js';

const listSchema = z.strictObject({ page: z.coerce.number().int().min(1).default(1) });

@ApiTags('Orders')
@Controller('orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  @RequirePermission('orders:read')
  @ApiOperation({ summary: 'List orders' })
  list(@CurrentUser() user: AuthUser, @Query({ schema: listSchema }) query: z.infer<typeof listSchema>) {
    return this.orders.list(user, query);
  }
}
```

`api-boilerplate/src/orders/orders.module.ts`

```ts
import { readFileSync } from 'node:fs';
import { Module } from '@nestjs/common';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { OrdersController } from './orders.controller.js';
import { OrdersService } from './orders.service.js';

@Module({
  imports: [
    ClientsModule.registerAsync([
      {
        name: 'ORDERS_SERVICE',
        useFactory: () => ({
          transport: Transport.TCP,
          options: {
            host: process.env.ORDERS_HOST ?? '127.0.0.1',
            port: Number(process.env.ORDERS_PORT ?? 4200),
            // Encrypts the connection and checks that it really is your service.
            ...(process.env.ORDERS_CA_FILE ? { tlsOptions: { ca: [readFileSync(process.env.ORDERS_CA_FILE, 'utf8')] } } : {}),
          },
        }),
      },
    ]),
  ],
  controllers: [OrdersController],
  providers: [OrdersService],
})
export class OrdersModule {}
```

Then:

1. Add `'orders:read': 'View orders'` to `PERMISSIONS` in `src/access-control/permissions.ts`, run `npm run seed`, and give it to a role.
2. Add `OrdersModule` to `imports` in `src/app.module.ts`.
3. For every action that **changes** something, write an audit entry in the gateway. Your service does not know the person's name; the gateway does. For actions with money or other risk, add `@RequireStepUp('sensitive')` to the route. See [`AGENTS.md`](../../AGENTS.md#rules-for-the-api).

## 4. The service: check the pass first

`main.ts` of your orders service. It listens for RPC only, with no public web address:

```ts
import { readFileSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { Transport, type MicroserviceOptions } from '@nestjs/microservices';
import { AppModule } from './app.module.js';

const tls = process.env.TLS_KEY_FILE && process.env.TLS_CERT_FILE;
const app = await NestFactory.createMicroservice<MicroserviceOptions>(AppModule, {
  transport: Transport.TCP,
  options: {
    host: process.env.HOST ?? '127.0.0.1', // in a container: 0.0.0.0, on a private network only
    port: Number(process.env.PORT ?? 4200),
    ...(tls ? { tlsOptions: { key: readFileSync(process.env.TLS_KEY_FILE!, 'utf8'), cert: readFileSync(process.env.TLS_CERT_FILE!, 'utf8') } } : {}),
  },
});
await app.listen();
```

`orders.controller.ts` of your orders service:

```ts
import { createPublicKey } from 'node:crypto';
import { Controller } from '@nestjs/common';
import { JwtVerifier } from '@nestjs/authentication';
import { MessagePattern, Payload, RpcException } from '@nestjs/microservices';
import { z } from 'zod';

const publicKey = createPublicKey(Buffer.from(process.env.SERVICE_PASS_PUBLIC_KEY ?? '', 'base64').toString());
const passes = new JwtVerifier({ key: publicKey, algorithms: ['ES256'], issuer: 'gateway', audience: 'orders', type: 'service-pass+jwt' });

/** Refuses a call without a valid pass for exactly this action. Returns who asks. */
async function caller(message: { pass?: unknown }, action: string): Promise<{ userId: string }> {
  try {
    const claims = await passes.verify(String(message.pass ?? ''));
    if (claims.act === action && typeof claims.sub === 'string') return { userId: claims.sub };
  } catch {
    // Expired, changed, signed by someone else or made for another service: the same answer for all.
  }
  throw new RpcException('refused');
}

const listInput = z.strictObject({ page: z.number().int().min(1) });

@Controller()
export class OrdersController {
  @MessagePattern('orders.list')
  async list(@Payload() message: { pass?: unknown; data?: unknown }) {
    const { userId } = await caller(message, 'orders.list');
    const input = listInput.safeParse(message.data);
    if (!input.success) throw new RpcException('invalid input');
    return { page: input.data.page, items: [], askedBy: userId };
  }
}
```

The service needs `@nestjs/authentication` for `JwtVerifier`. A service that is not written in NestJS can use any JWT library: check the ES256 signature, `iss` = `gateway`, `aud` = its own name, `exp`, the type `service-pass+jwt`, and `act`.

## 5. Show it in the web app

Nothing is special here. The web app calls the gateway like any other route: follow the [steps to add a feature](../../AGENTS.md#steps-to-add-a-feature).

## Good to know

- **Each service needs its own name** (`audience`), so a pass for `orders` does not open `billing`.
- **Passes can be replayed for 30 seconds** by someone who can already read your private network. TLS prevents that. For payments and other actions that must happen once, also send an idempotency key and let the service refuse a repeat.
- **Events** (`client.emit`) get no answer, and errors are not reported back. Put a pass in them too, and use them only for things that may arrive late or twice. A queued event can be older than 30 seconds, so give it a longer pass.
- **Do not let a service trust** a user id, role or tenant from `data`. Use the pass.
- **To change keys:** give the services both public keys, change the gateway's private key, then remove the old one.

## Check that it is safe

Do these before going live. Every one must be refused:

- [ ] Call the service without a pass.
- [ ] Use a pass that is older than 30 seconds.
- [ ] Use a pass for `orders.list` on another action.
- [ ] Use a pass made for `billing` on `orders`.
- [ ] Change one character of a pass.
- [ ] Reach the service's port from outside the private network.
- [ ] Call the gateway route as a person without the permission.

Then stop the service and open the page: the person must see a plain message within 5 seconds, and the log must show the request id.
