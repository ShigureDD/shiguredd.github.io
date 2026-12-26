---
sidebar_position: 3
description: "NestJS 12 engineering notes: CLI layout, modules and dependency injection, the request lifecycle, validation, config, Prisma, JWT auth with roles, OpenAPI, adapters, Jest testing, health checks, Docker and Vercel."
author: ShigureDD
tags:
  - NestJS
  - TypeScript
  - dependency injection
  - Deployment
keywords:
  - nestjs tutorial
  - nestjs 12
  - nestjs dependency injection
  - nestjs prisma
  - nestjs jwt roles guard
  - nestjs vercel
last_update:
  date: 2026/12/25 GMT+8
  author: ShigureDD
---

# NestJS

NestJS is a TypeScript framework for server-side Node.js applications. It adds modules, a dependency injection (DI) container and decorator-based routing on top of an HTTP adapter (Express by default, or Fastify, or plain `node:http`). The structure is the point. Every feature lives in a module, every dependency is declared, and cross-cutting concerns have a fixed place in the request pipeline. Pick it for medium to large APIs that several people maintain, or when you want the same shape for HTTP, queues and microservices. For a small API owned by a frontend team, route handlers in [Next.js](/docs/react/nextjs) or a bare Fastify app are less ceremony.

## Current versions

| Item | Value |
| --- | --- |
| Latest stable | NestJS 12.7.6 (`@nestjs/core`, `@nestjs/common`, `@nestjs/testing` and the platform packages) |
| CLI | `@nestjs/cli` 12.1.0, `@nestjs/schematics` 12.1.0 |
| Node.js to run a Nest 12 app | 20.19 or later, or 22.12 or later on the 22.x line |
| Node.js for the CLI generators | 22.22.3+, 24.15+ or 26+ |
| Node.js LTS lines | 26 "Lithium" is active LTS (26.15.1). 24 "Krypton" and 22 "Jod" are in maintenance. Node 20 reached end of life on 30 April 2026. |
| Module format | Core packages are ESM only since v12. CommonJS apps still load them through `require(esm)`. |
| Test runner in new projects | Vitest for ESM projects (the default), Jest for CommonJS projects |
| TypeScript in the CommonJS starter | `^6.0.2` |

Checked against the npm registry and the official docs in December 2026. Use the active LTS (Node 26) unless your platform forces something else.

:::warning
Nest 12 changed several defaults. New projects are ESM and use Vitest. Jest can load the ESM-only v12 packages only on Node 24.9 or later. The npm `latest` tag of `prisma` is Prisma 8, which is a different CLI. This page scaffolds a CommonJS project so that Jest is the runner, and pins Prisma 7. Read the [migration guide](https://docs.nestjs.com/migration-guide) before upgrading an existing v11 app.
:::

## Scaffold a project

```bash
npm i -g @nestjs/cli
nest new api --type cjs --package-manager npm
cd api
npm run start:dev
```

`nest new` asks for a module system. `--type esm` (the default) gives you Vitest. `--type cjs` gives you Jest and `ts-jest`. Both use oxlint and Prettier, both run in strict mode, and both get an `AGENTS.md` plus agent skills for coding assistants. The CLI also offers to set up NestJS Observe, the official hosted observability service. Pass `--no-observe` to skip it.

The CommonJS starter looks like this:

```text
api/
  src/
    app.controller.spec.ts   unit test next to the class it tests
    app.controller.ts
    app.module.ts            root module
    app.service.ts
    main.ts                  bootstrap(): creates the app and calls listen()
  test/
    app.e2e-spec.ts          end-to-end test with supertest
    jest-e2e.json
  jest.config.ts
  nest-cli.json              CLI options and compiler plugins
  tsconfig.json
  tsconfig.build.json
  .oxlintrc.json
  .prettierrc
  AGENTS.md
  CLAUDE.md
```

Generate features instead of writing boilerplate by hand:

```bash
nest g resource users      # module, controller, service, DTOs, entity and specs
nest g guard auth/roles    # a single building block
nest g module health --no-spec
```

Why the CLI matters: generators also register the new class in the nearest module. Forgetting that registration is the most common beginner error in Nest.

## Modules, controllers and providers

A **module** is a unit of encapsulation. A **controller** maps HTTP routes to methods. A **provider** is any class (or value) the container can create and inject, usually a service marked with `@Injectable()`. Providers are private to their module unless the module lists them in `exports`, and a consumer module must list the provider's module in `imports`.

The rest of this page builds a small users API with sign-in. Here is the users feature:

```typescript
// src/users/users.module.ts
import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

@Module({
  imports: [PrismaModule],
  controllers: [UsersController],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
```

```typescript
// src/users/users.controller.ts
import { Body, Controller, Get, Param, ParseIntPipe, Post } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { Public } from '../auth/public.decorator';
import { Roles } from '../auth/roles.decorator';
import { CreateUserDto } from './dto/create-user.dto';
import { UsersService } from './users.service';

@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Public()
  @Post()
  create(@Body() dto: CreateUserDto) {
    return this.users.create(dto);
  }

  @Roles(['admin'])
  @Get()
  findAll() {
    return this.users.findAll();
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.users.findOne(id);
  }
}
```

```typescript
// src/users/users.service.ts
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { hashPassword } from '../auth/password';
import { PrismaService } from '../prisma/prisma.service';
import { CreateUserDto } from './dto/create-user.dto';

const publicFields = { id: true, email: true, name: true, role: true } as const;

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
}

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateUserDto) {
    const { password, ...rest } = dto;
    try {
      return await this.prisma.user.create({
        data: { ...rest, passwordHash: await hashPassword(password) },
        select: publicFields,
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('Email already registered');
      }
      throw error;
    }
  }

  findAll() {
    return this.prisma.user.findMany({ select: publicFields });
  }

  async findOne(id: number) {
    const user = await this.prisma.user.findUnique({ where: { id }, select: publicFields });
    if (!user) {
      throw new NotFoundException(`User ${id} not found`);
    }
    return user;
  }

  findByEmailWithHash(email: string) {
    return this.prisma.user.findUnique({ where: { email } });
  }
}
```

The root module wires everything together:

```typescript
// src/app.module.ts
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from './auth/auth.module';
import { envSchema } from './config/env.schema';
import { HealthModule } from './health/health.module';
import { PrismaModule } from './prisma/prisma.module';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, cache: true, validationSchema: envSchema }),
    PrismaModule,
    UsersModule,
    AuthModule,
    HealthModule,
  ],
})
export class AppModule {}
```

Notes:

- Throw the built-in HTTP exceptions (`NotFoundException`, `ConflictException` and so on) from services. The default exception filter turns them into JSON responses with the right status code.
- `@Global()` modules skip the `imports` step. Use it for true infrastructure only (config is the usual case, via `isGlobal: true`). Global everything hides the dependency graph that modules exist to show.
- The error "Nest can't resolve dependencies of X" almost always means a provider is not in scope: it is missing from `providers`, its module is not imported, or its module does not export it.

## Dependency injection

Nest injects constructor parameters by class type. That works because TypeScript emits type metadata for decorated classes (`emitDecoratorMetadata`). Two consequences follow:

- An interface or a type alias has no runtime value, so it cannot be a token. Use a string or a `Symbol` token with `@Inject()`.
- `import type` erases the class, so the metadata says `Object` and resolution fails. Import injected classes as values.

### Scopes

| Scope | Lifetime | When to use |
| --- | --- | --- |
| `DEFAULT` | One instance for the whole app (singleton) | Almost everything. Recommended by the docs. |
| `REQUEST` | A new instance per incoming request, collected after the response | Per-request state such as a tenant or a correlation ID |
| `TRANSIENT` | A new instance for each consumer that injects it | Stateful helpers, for example a logger that carries its consumer's context |

`REQUEST` scope bubbles up the injection chain. If a controller depends on a request-scoped service, the controller becomes request scoped too, and so does everything between them. Each request then rebuilds that part of the graph, which costs latency and memory. `TRANSIENT` does not bubble. Controllers support only `DEFAULT` and `REQUEST`.

```typescript
// src/common/tenant-context.ts
import { Inject, Injectable, Scope } from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
import type { Request } from 'express';

@Injectable({ scope: Scope.REQUEST })
export class TenantContext {
  constructor(@Inject(REQUEST) private readonly request: Request) {}

  get tenantId(): string | undefined {
    const value = this.request.headers['x-tenant-id'];
    return typeof value === 'string' ? value : undefined;
  }
}
```

`import type` is fine here because `@Inject(REQUEST)` supplies an explicit token. If you only need a few values per request, Node's `AsyncLocalStorage` keeps every provider a singleton and avoids the bubbling cost.

### Custom providers

A class in `providers` is shorthand for `{ provide: X, useClass: X }`. The long form lets you swap what gets injected:

| Form | What it does | Typical use |
| --- | --- | --- |
| `useValue` | Injects a ready-made value | Constants, test doubles |
| `useClass` | Injects an instance of another class | Pick an implementation per environment |
| `useFactory` | Calls a function, which may be async and may inject other providers | Clients built from config |
| `useExisting` | Aliases one token to another provider | A second name for the same singleton |

```typescript
// src/billing/billing.module.ts
import { Inject, Injectable, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export const CLOCK = Symbol('CLOCK');
export const PAYMENTS_BASE_URL = 'PAYMENTS_BASE_URL';

export interface Clock {
  now(): Date;
}

@Injectable()
export class InvoiceService {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(PAYMENTS_BASE_URL) private readonly paymentsUrl: string,
  ) {}

  dueDate(days = 30): Date {
    const due = this.clock.now();
    due.setDate(due.getDate() + days);
    return due;
  }
}

@Module({
  providers: [
    InvoiceService,
    { provide: CLOCK, useValue: { now: () => new Date() } },
    {
      provide: PAYMENTS_BASE_URL,
      useFactory: (config: ConfigService) => config.getOrThrow<string>('PAYMENTS_BASE_URL'),
      inject: [ConfigService],
    },
  ],
  exports: [InvoiceService],
})
export class BillingModule {}
```

An async `useFactory` delays bootstrap until its promise resolves. That is useful for a connection that must exist before the first request. It also means a slow factory slows every cold start.

### Circular dependencies

When `UsersService` needs `OrdersService` and `OrdersService` needs `UsersService`, Nest cannot decide which to build first. The escape hatch is `forwardRef()` on both sides:

```typescript
// src/orders/orders.service.ts
import { forwardRef, Inject, Injectable } from '@nestjs/common';
import { UsersService } from '../users/users.service';

@Injectable()
export class OrdersService {
  constructor(
    @Inject(forwardRef(() => UsersService))
    private readonly users: UsersService,
  ) {}
}
```

Modules that import each other need the same treatment: `imports: [forwardRef(() => UsersModule)]`.

Why treat it as a smell rather than a fix:

- The order of instantiation is indeterminate. Do not call the other service from a constructor.
- A class with a `forwardRef` constructor dependency is first created as a placeholder. `#private` fields and a `this` captured in the constructor can break.
- Request-scoped providers in a cycle can end up `undefined`.
- Barrel files (`index.ts` that re-export everything) create cycles you did not write. Import from the file, not the folder.

The better fix is structural. Move the shared logic into a third provider that both depend on, or decouple with events.

## Request lifecycle

Every request passes the same pipeline. Knowing the order tells you where each concern belongs.

```mermaid
flowchart TD
  A["Incoming request"] --> B["Middleware: global, then module"]
  B --> C["Guards: global, controller, route"]
  C --> D["Interceptors before: global, controller, route"]
  D --> E["Pipes: global, controller, route, param"]
  E --> F["Controller handler and services"]
  F --> G["Interceptors after: route, controller, global"]
  G --> H["Response"]
  C -. "exception" .-> X["Exception filters: route, controller, global"]
  E -. "exception" .-> X
  F -. "exception" .-> X
  X --> H
```

| Component | Sees | Use it for |
| --- | --- | --- |
| Middleware | Raw `req` and `res`, no knowledge of the target handler | Body parsing, CORS, request IDs, Express or Fastify middleware |
| Guard | `ExecutionContext` (handler, class, request) | Authentication and authorization. Return `false` and Nest answers 403. |
| Interceptor | The handler call as an RxJS `Observable`, before and after | Timing, response mapping, caching, timeouts |
| Pipe | One argument at a time | Validation and transformation of `@Body()`, `@Param()`, `@Query()` |
| Exception filter | A thrown exception | Mapping errors to responses |

Rules worth remembering:

- Filters resolve from the lowest level up (route, then controller, then global), and only one filter handles a given exception.
- Exceptions thrown in middleware reach only global filters.
- Pipes for parameters run from the last parameter to the first.
- Global enhancers can be registered two ways. `app.useGlobalPipes()` and friends live outside the module system, cannot inject providers, and are not applied in e2e tests unless you apply them again. The `APP_PIPE`, `APP_GUARD`, `APP_INTERCEPTOR` and `APP_FILTER` provider tokens are part of DI and are picked up by the testing module.

A small interceptor that logs handler duration:

```typescript
// src/common/timing.interceptor.ts
import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { Observable, tap } from 'rxjs';

@Injectable()
export class TimingInterceptor implements NestInterceptor {
  private readonly logger = new Logger(TimingInterceptor.name);

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const started = performance.now();
    const req = context.switchToHttp().getRequest<{ method: string; url: string }>();
    return next.handle().pipe(
      tap(() => {
        const ms = Math.round(performance.now() - started);
        this.logger.log(`${req.method} ${req.url} ${ms}ms`);
      }),
    );
  }
}
```

## Validation

```bash
npm i class-validator class-transformer
```

Keep the global setup in one function so that `main.ts` and the e2e tests share it:

```typescript
// src/setup-app.ts
import { INestApplication, ValidationPipe } from '@nestjs/common';

export function setupApp(app: INestApplication): void {
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.enableShutdownHooks();
}
```

```typescript
// src/users/dto/create-user.dto.ts
import { IsEmail, IsString, Length } from 'class-validator';

export class CreateUserDto {
  @IsEmail()
  email!: string;

  @IsString()
  @Length(1, 80)
  name!: string;

  @IsString()
  @Length(12, 128)
  password!: string;
}
```

```typescript
// src/auth/dto/sign-in.dto.ts
import { IsEmail, IsString } from 'class-validator';

export class SignInDto {
  @IsEmail()
  email!: string;

  @IsString()
  password!: string;
}
```

| Option | Effect | Why turn it on |
| --- | --- | --- |
| `whitelist` | Strips properties that have no validation decorator | Stops mass assignment, for example a client sending `role` |
| `forbidNonWhitelisted` | Rejects the request with 400 instead of stripping | Clients learn about typos instead of silently losing data |
| `transform` | Turns the payload into a DTO instance and converts primitive path and query params to their declared types | `@Param('id') id: number` really is a number |

Gotchas:

- With `whitelist`, a property with no decorator at all is stripped. Give every field at least one decorator (`@IsOptional()` counts).
- Whitelisting protects you only if the DTO leaves out privileged fields. `CreateUserDto` has no `role`, so a public sign-up cannot create an admin.
- Nested objects need `@ValidateNested()` plus `@Type(() => Child)` from class-transformer, or the child is never validated.
- `transformOptions.enableImplicitConversion` converts with JavaScript constructors, so the string `'false'` becomes `true` for a boolean field. Parse booleans explicitly with `@Transform()`.

Nest 12 also ships `StandardSchemaValidationPipe`, which validates Zod, Valibot or ArkType schemas passed as `@Body({ schema: createUserSchema })`. Both pipes can be registered at once: `ValidationPipe` handles parameters typed with a class, the other handles parameters that declare a schema. `ValidationPipe` also gained an `errorFormat` option (`'list'` or `'grouped'`).

## Configuration

```bash
npm i @nestjs/config zod
```

```typescript
// src/config/env.schema.ts
import { z } from 'zod';

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.url(),
  JWT_SECRET: z.string().min(32),
});

export type Env = z.infer<typeof envSchema>;
```

`ConfigModule.forRoot({ isGlobal: true, cache: true, validationSchema: envSchema })` in `AppModule` loads `.env`, validates `process.env` at startup and fails fast with every broken variable listed. In v12, `validationSchema` accepts any Standard Schema, and the docs use Zod. Joi still works from v18. Environment variables are always strings, which is why `PORT` uses `z.coerce.number()`, and `ConfigService` serves the coerced values.

Read values with `config.getOrThrow<string>('JWT_SECRET')`, which throws when a key is missing. For full typing, inject `ConfigService<Env, true>` and call `config.get('PORT', { infer: true })`.

Gotchas:

- `validationSchema` validates environment variables only. Values from custom config files loaded with `load` and `registerAs()` are not checked by it.
- `.env` is for local development. In containers and on Vercel, set real environment variables and keep `.env` out of the image and out of Git.

## Persistence with Prisma

This page uses Prisma ORM 7. The reasons:

- The client is generated from `schema.prisma`, so query results are fully typed without hand-written entity classes.
- Migrations are generated from the declarative schema and committed as SQL.
- Queries return plain objects, which serialise cleanly and work with any authorization layer.
- The NestJS docs data chapter uses it as the main example.

TypeORM (`@nestjs/typeorm` 12.0.4 with TypeORM 1.1.4) is the main alternative. It fits Nest's decorator style: entities are decorated classes, and repositories are injected with `@InjectRepository(User)`. Pick it if your team already knows it or wants the Active Record or Data Mapper patterns. Nest also has first-party or documented integrations for Drizzle, MikroORM, Sequelize and Mongoose.

:::warning
The npm `latest` tag of `prisma` is 8.0.1. The NestJS docs warn that Prisma 8 is a different CLI without `migrate` or `generate`, so `npm install prisma` without a version breaks the setup below. Install `prisma@7` and `@prisma/client@7` and keep them on the same major.
:::

```bash
npm install prisma@7 dotenv --save-dev
npm install @prisma/client@7 @prisma/adapter-pg
npx prisma init --datasource-provider postgresql --output ../src/generated/prisma
```

`prisma init` creates `prisma/schema.prisma`, a `prisma7.config.ts` in the project root (named `prisma.config.ts` before Prisma 7.10) that reads `DATABASE_URL`, and a `.env` file. It also adds `.env` and the generated client folder to `.gitignore`.

```prisma
// prisma/schema.prisma
generator client {
  provider     = "prisma-client"
  output       = "../src/generated/prisma"
  moduleFormat = "cjs"
}

datasource db {
  provider = "postgresql"
}

model User {
  id           Int      @id @default(autoincrement())
  email        String   @unique
  name         String
  role         String   @default("user")
  passwordHash String
  createdAt    DateTime @default(now())
}
```

`moduleFormat = "cjs"` is needed in a CommonJS project, because the generated ESM client relies on `import.meta`. The connection URL is not in the schema. The config file reads it from `DATABASE_URL`.

Prisma 7 requires a driver adapter. Expose the client through a provider:

```typescript
// src/prisma/prisma.service.ts
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(configService: ConfigService) {
    const adapter = new PrismaPg({
      connectionString: configService.getOrThrow<string>('DATABASE_URL'),
    });
    super({ adapter });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
```

```typescript
// src/prisma/prisma.module.ts
import { Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';

@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class PrismaModule {}
```

Workflow:

```bash
npx prisma migrate dev --name init   # local: create and apply a migration
npx prisma generate                  # regenerate the client (migrate dev does not run it)
npx prisma migrate deploy            # CI or release step: apply committed migrations
```

The generated client is gitignored, so every clean build must run `prisma generate` before `nest build`. The simplest way is to change the build script in `package.json` to `"build": "prisma generate && nest build"`. `onModuleDestroy` runs only when shutdown hooks are enabled, which `setupApp()` does with `app.enableShutdownHooks()`.

For comparison, the TypeORM registration looks like this:

```typescript
// TypeORM alternative, in AppModule imports
TypeOrmModule.forRootAsync({
  inject: [ConfigService],
  useFactory: (config: ConfigService) => ({
    type: 'postgres',
    url: config.getOrThrow<string>('DATABASE_URL'),
    autoLoadEntities: true,
    synchronize: false,
  }),
}),
```

Never set `synchronize: true` in production. It alters the schema to match your entities and can drop data.

## JWT authentication and roles

Nest 12 introduced first-party packages for this: `@nestjs/authentication` (1.1.0) and `@nestjs/authorization` (1.0.0). The authentication package registers a global guard and covers sessions, JWT access tokens with rotating refresh tokens, API keys, TOTP, magic links and OpenID Connect. The authorization package expresses permissions as policy classes checked with `@Can()`. The official security chapters now teach these packages, and they are worth evaluating for a new app. I have read their docs but not run them.

The hand-written version below uses `@nestjs/jwt` (12.0.6). It has fewer moving parts and shows how guards, metadata and the `Reflector` fit together.

```bash
npm i @nestjs/jwt
```

```typescript
// src/auth/auth.types.ts
export type Role = 'user' | 'admin';

export interface JwtPayload {
  sub: string;
  email: string;
  role: Role;
}
```

```typescript
// src/auth/public.decorator.ts
import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
```

```typescript
// src/auth/roles.decorator.ts
import { Reflector } from '@nestjs/core';
import type { Role } from './auth.types';

export const Roles = Reflector.createDecorator<Role[]>();
```

```typescript
// src/auth/auth.guard.ts
import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import type { JwtPayload } from './auth.types';
import { IS_PUBLIC_KEY } from './public.decorator';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request & { user?: JwtPayload }>();
    const [type, token] = request.headers.authorization?.split(' ') ?? [];
    if (type !== 'Bearer' || !token) {
      throw new UnauthorizedException();
    }
    try {
      request.user = await this.jwt.verifyAsync<JwtPayload>(token);
    } catch {
      throw new UnauthorizedException();
    }
    return true;
  }
}
```

```typescript
// src/auth/roles.guard.ts
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { JwtPayload } from './auth.types';
import { Roles } from './roles.decorator';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride(Roles, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required || required.length === 0) {
      return true;
    }
    const { user } = context.switchToHttp().getRequest<{ user?: JwtPayload }>();
    return !!user && required.includes(user.role);
  }
}
```

```typescript
// src/auth/password.ts
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [saltHex, hashHex] = stored.split(':');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);
  return timingSafeEqual(actual, expected);
}
```

```typescript
// src/auth/auth.service.ts
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { UsersService } from '../users/users.service';
import type { JwtPayload, Role } from './auth.types';
import { verifyPassword } from './password';

@Injectable()
export class AuthService {
  constructor(
    private readonly users: UsersService,
    private readonly jwt: JwtService,
  ) {}

  async signIn(email: string, password: string) {
    const user = await this.users.findByEmailWithHash(email);
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      throw new UnauthorizedException('Invalid email or password');
    }
    const payload: JwtPayload = { sub: String(user.id), email: user.email, role: user.role as Role };
    return { accessToken: await this.jwt.signAsync(payload) };
  }
}
```

```typescript
// src/auth/auth.controller.ts
import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { AuthService } from './auth.service';
import { SignInDto } from './dto/sign-in.dto';
import { Public } from './public.decorator';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('sign-in')
  @HttpCode(200)
  signIn(@Body() dto: SignInDto) {
    return this.auth.signIn(dto.email, dto.password);
  }
}
```

```typescript
// src/auth/auth.module.ts
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { UsersModule } from '../users/users.module';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { RolesGuard } from './roles.guard';

@Module({
  imports: [
    UsersModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('JWT_SECRET'),
        signOptions: {
          algorithm: 'HS256',
          expiresIn: '15m',
          issuer: 'https://api.example.com',
          audience: 'api',
        },
        verifyOptions: {
          algorithms: ['HS256'],
          issuer: 'https://api.example.com',
          audience: 'api',
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    // Order matters: AuthGuard sets request.user, RolesGuard reads it.
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AuthModule {}
```

Why it is built this way:

- Registering the guards with `APP_GUARD` makes every route private by default. A forgotten decorator closes a route instead of opening it, and `@Public()` is the explicit exception.
- `getAllAndOverride` reads the handler first, then the class, so a route-level `@Roles()` overrides a controller-level one.
- Pinning `algorithms`, `issuer` and `audience` on verify rejects tokens minted for another service or with another algorithm.
- Global guards run in registration order. Guards added with `app.useGlobalGuards()` run after every `APP_GUARD`.

Limits of this version: the role sits inside the token, so a demoted admin keeps access until the token expires. Keep access tokens short. This version has no refresh tokens, revocation or rate limiting. Those are the parts where `@nestjs/authentication` and `@nestjs/throttler` earn their place.

## OpenAPI with @nestjs/swagger

```bash
npm i @nestjs/swagger
```

`main.ts` puts it all together:

```typescript
// src/main.ts
import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { setupApp } from './setup-app';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    logger: new ConsoleLogger({ json: process.env.NODE_ENV === 'production' }),
  });
  setupApp(app);

  if (process.env.NODE_ENV !== 'production') {
    const config = new DocumentBuilder()
      .setTitle('Example API')
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    const documentFactory = () => SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('docs', app, documentFactory);
  }

  await app.listen(process.env.PORT ?? 3000);
}
void bootstrap();
```

Swagger UI is then at `/docs`. Passing a factory defers document generation until the first request for it, which saves startup time.

Without help, every DTO property needs `@ApiProperty()`. The CLI plugin reads your TypeScript types and class-validator decorators at compile time and adds the metadata for you:

```json
{
  "collection": "@nestjs/schematics",
  "sourceRoot": "src",
  "compilerOptions": {
    "plugins": ["@nestjs/swagger"]
  }
}
```

Gotchas:

- The plugin runs inside `nest build` and `nest start`. `ts-jest` compiles without it, so tests that inspect the generated document see less metadata.
- The plugin only processes files with the configured suffixes (`.dto.ts` and `.entity.ts` by default).
- Decide deliberately whether production exposes the docs. The example above serves them outside production only.

## Express, Fastify or the Node adapter

| Adapter | Package | Notes |
| --- | --- | --- |
| `ExpressAdapter` (default) | `@nestjs/platform-express` (Express 5.3.0) | Largest middleware ecosystem. Most recipes assume it. |
| `FastifyAdapter` | `@nestjs/platform-fastify` (Fastify 5.12.10) | Fastify plugins, route constraints, its own logger |
| `NodeAdapter` | `@nestjs/platform-node` | Runs on `node:http` with no framework in between. The docs recommend it from v12.3, report it as the fastest of the three, and plan to make it the default in v13. |

Switching to Fastify:

```typescript
// src/main.ts (Fastify variant)
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter());
  await app.listen(process.env.PORT ?? 3000, '0.0.0.0');
}
void bootstrap();
```

Why the choice matters less than it looks: controllers, providers, guards and pipes are adapter agnostic. It matters where you touch the platform directly:

- Express middleware and recipes (Helmet, Multer and similar) need Fastify equivalents. Fastify plugins such as `@fastify/static` and `@fastify/multipart` must be v10 for Nest 12.
- Fastify listens on `localhost` only by default. In a container, pass `'0.0.0.0'` or the app is unreachable.
- Handlers that use `@Res()` get the platform's own response object, which differs between adapters. Avoid `@Res()` unless you need it.
- E2E tests must pass the same adapter to `createNestApplication()`. Without one, the testing module creates an Express app.

The framework overhead rarely dominates a real API that talks to a database. Start with the default and measure before switching.

## Testing with Jest

The CommonJS starter runs Jest 30 with `ts-jest`. Its `test` and `test:e2e` scripts start Node with `--experimental-vm-modules`. Two version constraints apply. Jest needs Node 24.9 or later to load the ESM-only Nest 12 packages (it fails with `ERR_REQUIRE_ASYNC_MODULE` on older versions). `ts-jest` 29.4.15 declares a TypeScript peer range below 7, so keep a Jest project on TypeScript 6, as the starter does.

### Unit tests

`Test.createTestingModule()` takes the same metadata as `@Module()` and builds a real DI container, so you can replace any provider with a double:

```typescript
// src/users/users.service.spec.ts
import { NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaService } from '../prisma/prisma.service';
import { UsersService } from './users.service';

describe('UsersService', () => {
  let service: UsersService;
  const prisma = {
    user: { findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn() },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const moduleRef = await Test.createTestingModule({
      providers: [UsersService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    service = moduleRef.get(UsersService);
  });

  it('throws NotFoundException for a missing user', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(service.findOne(42)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('never returns the password hash', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 1, email: 'a@example.com', name: 'A', role: 'user' });
    await service.findOne(1);
    expect(prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ select: expect.not.objectContaining({ passwordHash: true }) }),
    );
  });
});
```

`get()` returns static instances only. For request-scoped or transient providers, use `await moduleRef.resolve(X)`.

### End-to-end tests

E2E tests boot the whole `AppModule` and send real HTTP requests with supertest. `overrideProvider()` swaps the database for a fake:

```typescript
// test/app.e2e-spec.ts
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { PrismaService } from './../src/prisma/prisma.service';
import { setupApp } from './../src/setup-app';

describe('API (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue({
        user: { findUnique: jest.fn().mockResolvedValue(null) },
        $connect: jest.fn(),
        $disconnect: jest.fn(),
      })
      .compile();

    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('rejects unknown fields', () => {
    return request(app.getHttpServer())
      .post('/users')
      .send({ email: 'a@example.com', name: 'A', password: 'correct-horse-battery', role: 'admin' })
      .expect(400);
  });

  it('rejects bad credentials', () => {
    return request(app.getHttpServer())
      .post('/auth/sign-in')
      .send({ email: 'nobody@example.com', password: 'wrong-password' })
      .expect(401);
  });

  it('requires a token on private routes', () => {
    return request(app.getHttpServer()).get('/users/1').expect(401);
  });
});
```

```bash
npm test             # unit tests
npm run test:e2e     # uses test/jest-e2e.json
```

Notes:

- `setupApp(app)` is the reason that helper exists. Without it, the e2e app has no `ValidationPipe`, and the first test passes a request that production rejects.
- Config validation still runs in tests. Provide `DATABASE_URL` and `JWT_SECRET` (any valid placeholder values) in the CI environment or a Jest setup file.
- For tests against a real database, run PostgreSQL in a container and apply migrations with `prisma migrate deploy` before the suite.

## Logging and health checks

The built-in `ConsoleLogger` is enough for most services. `new ConsoleLogger({ json: true })` prints one JSON object per line, which log collectors such as CloudWatch, Vercel runtime logs or Loki parse without extra config. In v12, structured parameters passed to the logger are on by default. Create one logger per class with `new Logger(UsersService.name)` so every line carries its context. Reach for Pino or Winston only when you need transports or redaction that the built-in logger leaves out.

`@nestjs/terminus` (12.2.1) provides health endpoints for orchestrators:

```bash
npm i @nestjs/terminus
```

```typescript
// src/health/health.controller.ts
import { Controller, Get } from '@nestjs/common';
import {
  HealthCheck,
  HealthCheckService,
  MemoryHealthIndicator,
  PrismaHealthIndicator,
} from '@nestjs/terminus';
import { Public } from '../auth/public.decorator';
import { PrismaService } from '../prisma/prisma.service';

@Public()
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly memory: MemoryHealthIndicator,
    private readonly db: PrismaHealthIndicator,
    private readonly prisma: PrismaService,
  ) {}

  @Get('live')
  @HealthCheck()
  live() {
    return this.health.check([() => this.memory.checkHeap('memory_heap', '300mb')]);
  }

  @Get('ready')
  @HealthCheck()
  ready() {
    return this.health.check([() => this.db.pingCheck('database', this.prisma)]);
  }
}
```

```typescript
// src/health/health.module.ts
import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { PrismaModule } from '../prisma/prisma.module';
import { HealthController } from './health.controller';

@Module({
  imports: [TerminusModule.forRoot({ gracefulShutdownTimeoutMs: 1000 }), PrismaModule],
  controllers: [HealthController],
})
export class HealthModule {}
```

Why two endpoints: a failed liveness check restarts the container, and a restart does not repair a database that is down. So liveness checks only the process, and readiness checks the dependencies the app cannot work without. Any `'down'` indicator returns 503. With `gracefulShutdownTimeoutMs`, readiness answers 503 with status `'shutting_down'` as soon as `SIGTERM` arrives, so the load balancer drains traffic before the process exits.

Terminus v12 removed the legacy `HealthIndicator` base class and `HealthCheckError`. Custom indicators use `HealthIndicatorService` instead. `FetchHealthIndicator` replaces the deprecated `HttpHealthIndicator`.

## Microservices and queues

`@nestjs/microservices` runs the same controllers and providers over a message transport instead of HTTP. Built-in transports include TCP, Redis, NATS, RabbitMQ, MQTT and gRPC. `@MessagePattern()` handles request and response, `@EventPattern()` handles fire-and-forget events, and an HTTP app can listen on a transport at the same time (a hybrid application). Reach for it when you already need a broker. Do not split a codebase into services just because Nest makes it easy.

For background jobs in one service, use a queue. `@nestjs/bullmq` (12.1.0) wraps BullMQ 6.9.1, which stores jobs in Redis. BullMQ can also use pluggable backends such as PostgreSQL.

```bash
npm i @nestjs/bullmq bullmq ioredis
```

```typescript
// src/mail/mail.consumer.ts
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';

@Processor('mail')
export class MailConsumer extends WorkerHost {
  async process(job: Job<{ to: string; template: string }>): Promise<void> {
    // send the email; throw to let BullMQ retry
  }
}
```

Producers inject the queue with `@InjectQueue('mail')` and call `queue.add('welcome', data)`. Register consumers as providers, and configure retries and backoff in the job options. Queues need a long-lived worker process, which rules out serverless platforms (see the Vercel section).

## Docker multi-stage build

```dockerfile
# syntax=docker/dockerfile:1

FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# prisma generate only needs a syntactically valid URL; it does not connect
ARG DATABASE_URL="postgresql://build:build@localhost:5432/build"
# package.json "build" runs: prisma generate && nest build
RUN npm run build && npm prune --omit=dev

FROM node:26-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
USER node
EXPOSE 3000
CMD ["node", "dist/main"]
```

```text
# .dockerignore
node_modules
dist
coverage
.env
.env.*
.git
```

Why it looks like this:

- The build stage has the dev dependencies (Nest CLI, TypeScript, Prisma CLI). `npm prune --omit=dev` removes them before the runtime stage copies `node_modules`. The image ships compiled JavaScript only.
- `prisma generate` loads `prisma7.config.ts`, which requires `DATABASE_URL`. The build stage passes a placeholder through `ARG`; generation never connects to the database, and the ARG does not reach the runtime image.
- The Prisma client is generated into `src/generated`, so `nest build` compiles it into `dist`. Keep `@prisma/client` and `@prisma/adapter-pg` in `dependencies`.
- Migrations need the Prisma CLI, which the runtime image no longer has. Run `npx prisma migrate deploy` as a separate release job, for example from the build stage with `docker build --target build`.
- `USER node` drops root. The official Node images ship that user.
- The exec form of `CMD` makes Node PID 1, so it receives `SIGTERM` directly. With `enableShutdownHooks()`, Nest runs `onModuleDestroy` (closing Prisma), and in v12 the Express adapter drains in-flight requests. See [zero-downtime rolling deploys](/docs/cloud/aws/compute/zero-downtime-rolling-deploy) for the load balancer side.

## Deploying to Vercel

Vercel supports NestJS with zero configuration. It detects `src/main.ts` (or an `app`, `index` or `server` entry file in the root or `src/`) and builds the whole application as one Vercel Function. You keep the `bootstrap()` function and the `app.listen(process.env.PORT ?? 3000)` call that the CLI generated. Local development and CLI deploys need Vercel CLI 48.4.0 or later. See [Deploying to Vercel](/docs/cloud/vercel/deploy) for projects, environments and domains.

New projects use Fluid compute by default. When requests share a function instance, Nest reuses the DI container it already built, so singletons and connection pools survive between those requests.

Caveats:

- **One function, one set of limits.** The Vercel Functions limits apply to the entire app: 250 MB uncompressed bundle, or up to 5 GB with large functions (Beta, on eligible projects). Remove dependencies that controllers and providers do not use at runtime.
- **Cold starts include Nest bootstrap.** Module scanning, DI and async factories all run on a cold start. Keep async factories fast.
- **No background work.** Do not run BullMQ workers or in-process schedulers. Use Vercel Schedules (Beta) in `vercel.json`, which calls a path on a cron pattern. It sends `POST` by default (set `requestMethod` to `GET` if your route needs it), and it sends `CRON_SECRET` as a bearer token that your route must check.
- **Streaming counts toward duration.** Server-sent events and other streamed responses are limited by the function's maximum duration.
- **Database connections.** Many instances can open many connections. Use a pooled connection string from your database provider.
- **Two middleware layers.** Vercel Routing Middleware runs before the request reaches the function. Nest middleware, guards and interceptors run inside it.
- **Generated client.** `prisma generate` must run during the Vercel build. The `"build": "prisma generate && nest build"` script covers that.
- **Adapter.** Vercel's NestJS guide documents only the default Express adapter. Test Fastify or `NodeAdapter` in a preview deployment before relying on them.

Vercel Functions support WebSockets with Fluid compute, but connections close at the function's max duration, and Vercel's guide does not cover Nest gateways (socket.io). For long-lived sockets, long jobs or queue workers, use a container platform (Docker image above) instead.

## NestJS, FastAPI and ASP.NET Core

The three frameworks solve DI differently. Compare with [FastAPI](/docs/programming-langauge/python/fastapi) and [.NET service lifetimes](/docs/dotNet/service-lifetimes).

| Concept | NestJS | FastAPI | ASP.NET Core |
| --- | --- | --- | --- |
| Registration | `providers` in a `@Module()` | None. Dependencies are functions passed to `Depends()` | `IServiceCollection` in `Program.cs` |
| Resolved by | Constructor parameter types and tokens | Function parameters | Constructor parameter types |
| One per app | `DEFAULT` scope | A module-level object or a cached dependency | `AddSingleton` |
| One per request | `Scope.REQUEST` | A `Depends()` result, cached within one request by default | `AddScoped` |
| New each time | `Scope.TRANSIENT` (per consumer) | Call the factory yourself | `AddTransient` (per resolution) |
| Encapsulation | Modules with explicit `exports` | None | None by default |

The biggest difference is how each handles a long-lived service that depends on a short-lived one. In ASP.NET Core, a singleton that captures a scoped service is a captive dependency bug, and `ValidateScopes` exists to catch it. Nest avoids the bug by making the request scope contagious: everything that depends on a request-scoped provider becomes request scoped. That is safe but can quietly rebuild large parts of the graph on every request. FastAPI has no container lifetimes to mix up, because dependencies are plain function calls.

## Gotchas

1. **Provider not in scope.** "Nest can't resolve dependencies" means a missing `providers`, `imports` or `exports` entry, or an injected class imported with `import type`.
2. **Global pipes and guards in tests.** `app.useGlobal*()` registrations are not in the testing module. Share a setup function or use the `APP_*` tokens.
3. **Request scope spreads.** One request-scoped provider deep in the graph makes its consumers request scoped. Prefer `AsyncLocalStorage` for per-request values.
4. **`forwardRef` hides design problems.** Barrel files cause many cycles. Extract a shared provider instead.
5. **Whitelisting strips undecorated fields.** Every DTO property needs at least one decorator, and DTOs must leave out privileged fields.
6. **Prisma 8 on `latest`.** Pin `prisma@7` and `@prisma/client@7` until the Nest docs cover Prisma 8.
7. **Jest on Nest 12.** Needs Node 24.9 or later, and `ts-jest` does not support TypeScript 7 yet. New ESM projects use Vitest instead.
8. **Fastify binds to localhost.** Pass `'0.0.0.0'` in containers.
9. **Guard order.** `APP_GUARD` providers run in registration order, before guards added with `app.useGlobalGuards()`. Authentication must come before role checks.
10. **Stale roles in JWTs.** Claims live until the token expires. Keep access tokens short, or load the user on each request.
11. **Shutdown hooks are opt-in.** Without `app.enableShutdownHooks()`, `onModuleDestroy` never runs and connections are cut on `SIGTERM`.
12. **`synchronize: true` in TypeORM.** Never in production.
13. **Swagger plugin and tests.** `ts-jest` does not run the CLI plugin, so documents generated in tests are missing metadata.
14. **`@Res()` switches to manual mode.** Interceptors and the standard response handling no longer apply unless you pass `{ passthrough: true }`.
15. **Serverless is not a worker.** Queues, schedulers and long-lived WebSocket connections need a long-running process.

## References

- [NestJS documentation](https://docs.nestjs.com/)
- [NestJS migration guide (v11 to v12)](https://docs.nestjs.com/migration-guide)
- [NestJS releases on GitHub](https://github.com/nestjs/nest/releases)
- [Request lifecycle](https://docs.nestjs.com/faq/request-lifecycle)
- [Injection scopes](https://docs.nestjs.com/fundamentals/injection-scopes)
- [Custom providers](https://docs.nestjs.com/fundamentals/custom-providers)
- [Circular dependency](https://docs.nestjs.com/fundamentals/circular-dependency)
- [Execution context and Reflector](https://docs.nestjs.com/fundamentals/execution-context)
- [Validation](https://docs.nestjs.com/application/validation)
- [Configuration](https://docs.nestjs.com/application/configuration)
- [Prisma with NestJS](https://docs.nestjs.com/data/prisma)
- [Authentication](https://docs.nestjs.com/security/authentication)
- [OpenAPI introduction](https://docs.nestjs.com/openapi/introduction)
- [HTTP adapters and performance](https://docs.nestjs.com/http/performance)
- [Testing](https://docs.nestjs.com/fundamentals/testing)
- [Health checks with Terminus](https://docs.nestjs.com/reliability/terminus)
- [Deployment](https://docs.nestjs.com/deployment)
- [NestJS on Vercel](https://vercel.com/docs/frameworks/backend/nestjs)
- [Prisma documentation](https://www.prisma.io/docs)
- [TypeORM](https://typeorm.io/)
- [Node.js releases](https://nodejs.org/en/about/previous-releases)
