---
sidebar_position: 3
description: "NestJS 12 工程筆記：CLI 專案結構、modules 與依賴注入、request lifecycle、驗證、設定、Prisma、JWT 認證與角色、OpenAPI、adapter、Jest 測試、health check、Docker 及 Vercel。"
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

NestJS 是一個用 TypeScript 寫伺服器端 Node.js 應用程式的框架。它在 HTTP adapter（預設是 Express，亦可以用 Fastify 或純 `node:http`）之上加入 modules、依賴注入（DI）container 和以 decorator 定義的路由。重點在於結構。每個功能都放在一個 module 內，每個依賴都要宣告，而橫切關注點（cross-cutting concerns）在 request pipeline 中有固定位置。適合由多人維護的中至大型 API，或者想 HTTP、queue 和 microservices 都用同一種結構的情況。如果是前端團隊自己擁有的小型 API，用 [Next.js](/docs/react/nextjs) 的 route handlers 或者一個簡單的 Fastify 應用程式，儀式感會少很多。

## 目前版本

| 項目 | 值 |
| --- | --- |
| 最新穩定版 | NestJS 12.7.6（`@nestjs/core`、`@nestjs/common`、`@nestjs/testing` 及各 platform 套件） |
| CLI | `@nestjs/cli` 12.1.0、`@nestjs/schematics` 12.1.0 |
| 執行 Nest 12 應用程式所需的 Node.js | 20.19 或以上，或 22.x 系列的 22.12 或以上 |
| CLI generators 所需的 Node.js | 22.22.3+、24.15+ 或 26+ |
| Node.js LTS 系列 | 26 "Lithium" 是 active LTS（26.15.1）。24 "Krypton" 和 22 "Jod" 處於 maintenance。Node 20 已於 2026 年 4 月 30 日 end of life。 |
| 模組格式 | 自 v12 起核心套件只提供 ESM。CommonJS 應用程式仍可透過 `require(esm)` 載入。 |
| 新專案的測試工具 | ESM 專案（預設）用 Vitest，CommonJS 專案用 Jest |
| CommonJS starter 的 TypeScript | `^6.0.2` |

已於 2026 年 12 月對照 npm registry 及官方文件核實。除非平台另有限制，否則使用 active LTS（Node 26）。

:::warning
Nest 12 改了幾個預設值。新專案是 ESM 並使用 Vitest。Jest 只有在 Node 24.9 或以上才能載入只有 ESM 的 v12 套件。`prisma` 的 npm `latest` tag 是 Prisma 8，那是另一個 CLI。本頁建立 CommonJS 專案，讓 Jest 作為測試工具，並把 Prisma 固定在 7。升級現有 v11 應用程式前，請先閱讀 [migration guide](https://docs.nestjs.com/migration-guide)。
:::

## 建立專案

```bash
npm i -g @nestjs/cli
nest new api --type cjs --package-manager npm
cd api
npm run start:dev
```

`nest new` 會問你用哪種模組系統。`--type esm`（預設）會給你 Vitest。`--type cjs` 會給你 Jest 和 `ts-jest`。兩者都用 oxlint 和 Prettier，都以 strict mode 執行，都會附帶一個 `AGENTS.md` 及給程式編寫助手用的 agent skills。CLI 亦會提議設定 NestJS Observe，即官方託管的 observability 服務。傳入 `--no-observe` 可以略過。

CommonJS starter 的結構如下：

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

用 generators 產生功能，不要手寫 boilerplate：

```bash
nest g resource users      # module, controller, service, DTOs, entity and specs
nest g guard auth/roles    # a single building block
nest g module health --no-spec
```

CLI 為何重要：generators 亦會把新 class 登記到最近的 module。忘記登記是 Nest 初學者最常見的錯誤。

## Modules、controllers 與 providers

**module** 是封裝的單位。**controller** 把 HTTP 路由對應到方法。**provider** 是 container 可以建立並注入的任何 class（或值），通常是標記了 `@Injectable()` 的 service。Provider 對其 module 是私有的，除非該 module 把它列在 `exports`，而使用方的 module 必須在 `imports` 列出 provider 所屬的 module。

本頁其餘部分會建立一個有登入功能的小型 users API。以下是 users 功能：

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

根 module 把所有東西接起來：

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

注意事項：

- 在 services 中拋出內建的 HTTP exceptions（`NotFoundException`、`ConflictException` 等）。預設的 exception filter 會把它們轉成帶正確狀態碼的 JSON 回應。
- `@Global()` modules 可以省去 `imports` 這一步。只用於真正的基礎設施（設定是常見例子，透過 `isGlobal: true`）。全部設成 global 會隱藏 modules 本來要展示的依賴圖。
- 錯誤訊息 "Nest can't resolve dependencies of X" 幾乎一定代表某個 provider 不在範圍內：它不在 `providers` 中、它的 module 沒有被 import，或者它的 module 沒有 export 它。

## 依賴注入

Nest 按 class 類型注入建構函式參數。這之所以可行，是因為 TypeScript 會為有 decorator 的 class 輸出類型 metadata（`emitDecoratorMetadata`）。由此有兩個後果：

- interface 或 type alias 在執行時沒有值，所以不能作為 token。請配合 `@Inject()` 使用字串或 `Symbol` token。
- `import type` 會抹去 class，於是 metadata 變成 `Object`，解析失敗。被注入的 class 要以值的方式 import。

### Scopes

| Scope | 生命週期 | 何時使用 |
| --- | --- | --- |
| `DEFAULT` | 整個應用程式一個實例（singleton） | 幾乎所有情況。官方文件推薦。 |
| `REQUEST` | 每個進來的 request 一個新實例，回應後回收 | 每個 request 的狀態，例如 tenant 或 correlation ID |
| `TRANSIENT` | 每個注入它的使用者一個新實例 | 有狀態的輔助類別，例如帶有使用者 context 的 logger |

`REQUEST` scope 會沿注入鏈向上擴散。如果 controller 依賴一個 request-scoped service，該 controller 亦會變成 request scoped，兩者之間的所有東西也一樣。之後每個 request 都要重建那部分的依賴圖，耗費延遲和記憶體。`TRANSIENT` 不會擴散。Controllers 只支援 `DEFAULT` 和 `REQUEST`。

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

這裏用 `import type` 沒有問題，因為 `@Inject(REQUEST)` 提供了明確的 token。如果每個 request 只需要幾個值，Node 的 `AsyncLocalStorage` 可以讓所有 provider 保持 singleton，避免擴散的成本。

### Custom providers

在 `providers` 中寫一個 class 是 `{ provide: X, useClass: X }` 的簡寫。完整寫法讓你替換注入的內容：

| 形式 | 作用 | 典型用途 |
| --- | --- | --- |
| `useValue` | 注入一個現成的值 | 常數、測試替身 |
| `useClass` | 注入另一個 class 的實例 | 按環境選擇實作 |
| `useFactory` | 呼叫一個函式，可以是 async，亦可以注入其他 providers | 由設定建立的用戶端 |
| `useExisting` | 把一個 token 作為另一個 provider 的別名 | 同一個 singleton 的第二個名稱 |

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

async `useFactory` 會延遲 bootstrap，直到它的 promise resolve 為止。這對於必須在第一個 request 前建立好的連線很有用。這亦代表一個慢的 factory 會拖慢每次 cold start。

### 循環依賴

當 `UsersService` 需要 `OrdersService`，而 `OrdersService` 又需要 `UsersService`，Nest 無法決定先建立哪一個。逃生出口是在兩邊都使用 `forwardRef()`：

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

互相 import 的 modules 亦要同樣處理：`imports: [forwardRef(() => UsersModule)]`。

為何把它視為壞味道而不是解決方法：

- 實例化的次序不確定。不要在建構函式中呼叫另一個 service。
- 有 `forwardRef` 建構函式依賴的 class 會先以佔位物件建立。`#private` 欄位及在建構函式中捕獲的 `this` 可能會出錯。
- 循環中的 request-scoped providers 可能變成 `undefined`。
- Barrel files（重新 export 所有東西的 `index.ts`）會造成你沒有寫過的循環。從檔案 import，不要從資料夾 import。

較好的修正是結構上的。把共用邏輯搬到第三個 provider，讓兩者都依賴它，或者用 events 解耦。

## Request lifecycle

每個 request 都經過同一條 pipeline。知道次序，就知道每個關注點應放在哪裏。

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

| 元件 | 看到甚麼 | 用途 |
| --- | --- | --- |
| Middleware | 原始的 `req` 和 `res`，不知道目標 handler | Body 解析、CORS、request ID、Express 或 Fastify middleware |
| Guard | `ExecutionContext`（handler、class、request） | 認證及授權。回傳 `false`，Nest 就回應 403。 |
| Interceptor | 以 RxJS `Observable` 表示的 handler 呼叫，前後皆可處理 | 計時、回應轉換、快取、逾時 |
| Pipe | 每次一個參數 | 驗證及轉換 `@Body()`、`@Param()`、`@Query()` |
| Exception filter | 被拋出的 exception | 把錯誤對應到回應 |

值得記住的規則：

- Filters 由最低層向上解析（先 route，再 controller，再 global），而一個 exception 只會由一個 filter 處理。
- 在 middleware 中拋出的 exception 只會到達 global filters。
- 參數的 pipes 由最後一個參數執行到第一個。
- Global enhancers 有兩種登記方式。`app.useGlobalPipes()` 之類存在於 module 系統之外，不能注入 providers，而且在 e2e 測試中除非再套用一次，否則不會生效。`APP_PIPE`、`APP_GUARD`、`APP_INTERCEPTOR` 和 `APP_FILTER` 這些 provider tokens 屬於 DI 的一部分，testing module 會載入它們。

一個記錄 handler 耗時的小型 interceptor：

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

## 驗證

```bash
npm i class-validator class-transformer
```

把全域設定放在一個函式中，讓 `main.ts` 和 e2e 測試共用：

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

| 選項 | 效果 | 為何開啟 |
| --- | --- | --- |
| `whitelist` | 移除沒有驗證 decorator 的屬性 | 防止 mass assignment，例如用戶端送出 `role` |
| `forbidNonWhitelisted` | 以 400 拒絕 request，而不是移除 | 用戶端會知道自己打錯字，而不是靜靜地失去資料 |
| `transform` | 把 payload 轉成 DTO 實例，並把基本類型的 path 和 query 參數轉成宣告的類型 | `@Param('id') id: number` 真的是一個 number |

陷阱：

- 開啟 `whitelist` 後，完全沒有 decorator 的屬性會被移除。每個欄位至少要有一個 decorator（`@IsOptional()` 也算）。
- Whitelisting 只有在 DTO 不包含特權欄位時才有保護作用。`CreateUserDto` 沒有 `role`，所以公開註冊無法建立 admin。
- 巢狀物件需要 `@ValidateNested()` 加上 class-transformer 的 `@Type(() => Child)`，否則子物件永遠不會被驗證。
- `transformOptions.enableImplicitConversion` 用 JavaScript 建構函式轉換，所以 boolean 欄位的字串 `'false'` 會變成 `true`。請用 `@Transform()` 明確解析 boolean。

Nest 12 亦提供 `StandardSchemaValidationPipe`，它驗證以 `@Body({ schema: createUserSchema })` 傳入的 Zod、Valibot 或 ArkType schema。兩個 pipe 可以同時登記：`ValidationPipe` 處理以 class 為類型的參數，另一個處理宣告了 schema 的參數。`ValidationPipe` 亦新增了 `errorFormat` 選項（`'list'` 或 `'grouped'`）。

## 設定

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

在 `AppModule` 中使用 `ConfigModule.forRoot({ isGlobal: true, cache: true, validationSchema: envSchema })` 會載入 `.env`、在啟動時驗證 `process.env`，並列出所有有問題的變數後立即失敗。在 v12，`validationSchema` 接受任何 Standard Schema，官方文件使用 Zod。Joi 由 v18 起仍然可用。環境變數永遠是字串，所以 `PORT` 用 `z.coerce.number()`，而 `ConfigService` 提供的是轉換後的值。

用 `config.getOrThrow<string>('JWT_SECRET')` 讀取值，key 不存在時會拋出錯誤。要完整類型，注入 `ConfigService<Env, true>` 並呼叫 `config.get('PORT', { infer: true })`。

陷阱：

- `validationSchema` 只驗證環境變數。以 `load` 和 `registerAs()` 載入的自訂設定檔的值不會被它檢查。
- `.env` 用於本機開發。在容器及 Vercel 上，請設定真正的環境變數，並讓 `.env` 不進入 image 及 Git。

## 用 Prisma 處理持久化

本頁使用 Prisma ORM 7。原因如下：

- 用戶端由 `schema.prisma` 產生，所以查詢結果有完整類型，不用手寫 entity class。
- Migrations 由宣告式 schema 產生，並以 SQL 形式 commit。
- 查詢回傳普通物件，序列化乾淨，可配合任何授權層使用。
- NestJS 文件的資料章節以它作為主要例子。

TypeORM（`@nestjs/typeorm` 12.0.4 配合 TypeORM 1.1.4）是主要替代方案。它符合 Nest 的 decorator 風格：entities 是有 decorator 的 class，repositories 以 `@InjectRepository(User)` 注入。如果團隊已經熟悉它，或想用 Active Record 或 Data Mapper 模式，就選它。Nest 亦有 Drizzle、MikroORM、Sequelize 和 Mongoose 的官方或有文件記載的整合。

:::warning
`prisma` 的 npm `latest` tag 是 8.0.1。NestJS 文件警告 Prisma 8 是另一個 CLI，沒有 `migrate` 或 `generate`，所以不指定版本執行 `npm install prisma` 會破壞以下設定。請安裝 `prisma@7` 和 `@prisma/client@7`，並保持兩者在同一個 major 版本。
:::

```bash
npm install prisma@7 dotenv --save-dev
npm install @prisma/client@7 @prisma/adapter-pg
npx prisma init --datasource-provider postgresql --output ../src/generated/prisma
```

`prisma init` 會建立 `prisma/schema.prisma`、在專案根目錄建立一個讀取 `DATABASE_URL` 的 `prisma7.config.ts`（Prisma 7.10 之前名為 `prisma.config.ts`），以及一個 `.env` 檔案。它亦會把 `.env` 和產生的用戶端資料夾加入 `.gitignore`。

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

CommonJS 專案需要 `moduleFormat = "cjs"`，因為產生的 ESM 用戶端依賴 `import.meta`。連線 URL 不在 schema 中，設定檔會從 `DATABASE_URL` 讀取。

Prisma 7 需要 driver adapter。透過一個 provider 提供用戶端：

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

工作流程：

```bash
npx prisma migrate dev --name init   # local: create and apply a migration
npx prisma generate                  # regenerate the client (migrate dev does not run it)
npx prisma migrate deploy            # CI or release step: apply committed migrations
```

產生的用戶端在 gitignore 中，所以每次乾淨 build 都必須在 `nest build` 前執行 `prisma generate`。最簡單的方法是把 `package.json` 的 build script 改成 `"build": "prisma generate && nest build"`。`onModuleDestroy` 只有在啟用 shutdown hooks 時才會執行，`setupApp()` 以 `app.enableShutdownHooks()` 啟用了它。

作為比較，TypeORM 的登記方式如下：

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

切勿在 production 設定 `synchronize: true`。它會修改 schema 以配合你的 entities，可能會刪除資料。

## JWT 認證與角色

Nest 12 為此推出了官方套件：`@nestjs/authentication`（1.1.0）和 `@nestjs/authorization`（1.0.0）。authentication 套件會登記一個 global guard，涵蓋 sessions、帶輪換 refresh tokens 的 JWT access tokens、API keys、TOTP、magic links 及 OpenID Connect。authorization 套件把權限表達為 policy class，以 `@Can()` 檢查。官方的安全章節現在以這些套件教學，新應用程式值得評估。我讀過它們的文件，但未實際執行過。

以下手寫版本使用 `@nestjs/jwt`（12.0.6）。它的組件較少，並展示 guards、metadata 和 `Reflector` 如何配合。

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

為何這樣設計：

- 以 `APP_GUARD` 登記 guards，所有路由預設都是私有的。忘記加 decorator 會關閉路由而不是開放它，而 `@Public()` 是明確的例外。
- `getAllAndOverride` 先讀 handler，再讀 class，所以路由層級的 `@Roles()` 會覆蓋 controller 層級的設定。
- 在驗證時固定 `algorithms`、`issuer` 和 `audience`，可拒絕為其他服務簽發或使用其他演算法的 tokens。
- Global guards 按登記次序執行。以 `app.useGlobalGuards()` 加入的 guards 會在所有 `APP_GUARD` 之後執行。

這個版本的限制：角色放在 token 內，所以被降級的 admin 在 token 到期前仍有權限。Access tokens 要保持短效。這個版本沒有 refresh tokens、撤銷或速率限制。這些正是 `@nestjs/authentication` 和 `@nestjs/throttler` 發揮價值的地方。

## 用 @nestjs/swagger 產生 OpenAPI

```bash
npm i @nestjs/swagger
```

`main.ts` 把所有東西組合起來：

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

之後 Swagger UI 位於 `/docs`。傳入 factory 會把文件產生延遲到第一次請求它時，節省啟動時間。

沒有輔助的話，每個 DTO 屬性都需要 `@ApiProperty()`。CLI plugin 會在編譯時讀取你的 TypeScript 類型和 class-validator decorators，並替你加入 metadata：

```json
{
  "collection": "@nestjs/schematics",
  "sourceRoot": "src",
  "compilerOptions": {
    "plugins": ["@nestjs/swagger"]
  }
}
```

陷阱：

- Plugin 在 `nest build` 和 `nest start` 中執行。`ts-jest` 編譯時不會用它，所以檢查產生文件的測試看到的 metadata 較少。
- Plugin 只處理有指定後綴的檔案（預設為 `.dto.ts` 和 `.entity.ts`）。
- 要刻意決定 production 是否公開文件。上面的例子只在 production 以外提供文件。

## Express、Fastify 還是 Node adapter

| Adapter | 套件 | 備註 |
| --- | --- | --- |
| `ExpressAdapter`（預設） | `@nestjs/platform-express`（Express 5.3.0） | Middleware 生態最大。大部分 recipes 都假設用它。 |
| `FastifyAdapter` | `@nestjs/platform-fastify`（Fastify 5.12.10） | Fastify plugins、route constraints、它自己的 logger |
| `NodeAdapter` | `@nestjs/platform-node` | 直接在 `node:http` 上執行，中間沒有框架。官方文件由 v12.3 起推薦它，指它是三者中最快的，並計劃在 v13 把它設為預設。 |

切換到 Fastify：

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

為何這個選擇沒有看起來那麼重要：controllers、providers、guards 和 pipes 與 adapter 無關。只有在直接接觸平台的地方才有影響：

- Express middleware 和 recipes（Helmet、Multer 等）需要 Fastify 的對應方案。`@fastify/static` 和 `@fastify/multipart` 等 Fastify plugins 必須是 v10 才能配合 Nest 12。
- Fastify 預設只監聽 `localhost`。在容器中要傳入 `'0.0.0.0'`，否則無法連接應用程式。
- 使用 `@Res()` 的 handlers 會拿到平台自己的 response 物件，不同 adapter 之間有差異。除非有需要，否則避免用 `@Res()`。
- E2E 測試必須把同一個 adapter 傳給 `createNestApplication()`。沒有傳入的話，testing module 會建立 Express 應用程式。

在會存取資料庫的真實 API 中，框架的開銷很少是主要因素。先用預設，量度後才考慮切換。

## 用 Jest 測試

CommonJS starter 以 `ts-jest` 執行 Jest 30。它的 `test` 和 `test:e2e` scripts 以 `--experimental-vm-modules` 啟動 Node。有兩個版本限制。Jest 需要 Node 24.9 或以上才能載入只有 ESM 的 Nest 12 套件（較舊版本會以 `ERR_REQUIRE_ASYNC_MODULE` 失敗）。`ts-jest` 29.4.15 宣告的 TypeScript peer 範圍低於 7，所以 Jest 專案要保持在 TypeScript 6，與 starter 一樣。

### 單元測試

`Test.createTestingModule()` 接受與 `@Module()` 相同的 metadata，並建立一個真正的 DI container，所以你可以把任何 provider 換成替身：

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

`get()` 只回傳 static 實例。對於 request-scoped 或 transient providers，請用 `await moduleRef.resolve(X)`。

### 端對端測試

E2E 測試會啟動整個 `AppModule`，並以 supertest 發送真正的 HTTP requests。`overrideProvider()` 把資料庫換成假物件：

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

注意事項：

- `setupApp(app)` 正是那個輔助函式存在的原因。沒有它，e2e 應用程式就沒有 `ValidationPipe`，第一個測試會放行一個 production 會拒絕的 request。
- 設定驗證在測試中仍會執行。請在 CI 環境或 Jest setup file 中提供 `DATABASE_URL` 和 `JWT_SECRET`（任何有效的佔位值）。
- 若要對真實資料庫測試，請在容器中執行 PostgreSQL，並在測試前以 `prisma migrate deploy` 套用 migrations。

## 日誌與 health checks

內建的 `ConsoleLogger` 足夠大部分服務使用。`new ConsoleLogger({ json: true })` 每行輸出一個 JSON 物件，CloudWatch、Vercel runtime logs 或 Loki 等日誌收集器不用額外設定就能解析。在 v12，傳給 logger 的結構化參數預設開啟。用 `new Logger(UsersService.name)` 為每個 class 建立一個 logger，讓每行都帶有 context。只有在需要內建 logger 沒有的 transports 或遮蔽功能時，才改用 Pino 或 Winston。

`@nestjs/terminus`（12.2.1）為 orchestrators 提供 health endpoints：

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

為何要兩個 endpoints：liveness check 失敗會重啟容器，而重啟不能修好一個停機的資料庫。所以 liveness 只檢查程序本身，readiness 檢查應用程式缺之不可的依賴。任何 `'down'` indicator 都會回傳 503。設定 `gracefulShutdownTimeoutMs` 後，`SIGTERM` 一到，readiness 就會以狀態 `'shutting_down'` 回應 503，讓 load balancer 在程序結束前排走流量。

Terminus v12 移除了舊的 `HealthIndicator` base class 和 `HealthCheckError`。自訂 indicators 改用 `HealthIndicatorService`。`FetchHealthIndicator` 取代已棄用的 `HttpHealthIndicator`。

## Microservices 與 queues

`@nestjs/microservices` 以訊息傳輸代替 HTTP，執行同樣的 controllers 和 providers。內建傳輸包括 TCP、Redis、NATS、RabbitMQ、MQTT 和 gRPC。`@MessagePattern()` 處理 request 與 response，`@EventPattern()` 處理 fire-and-forget events，而 HTTP 應用程式可以同時監聽一個傳輸（hybrid application）。已經需要 broker 時才用它。不要只因為 Nest 讓拆分變得容易，就把程式碼庫拆成多個服務。

單一服務內的背景工作，請用 queue。`@nestjs/bullmq`（12.1.0）封裝 BullMQ 6.9.1，它把 jobs 存放在 Redis。BullMQ 亦可以使用 PostgreSQL 等可插拔後端。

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

Producers 以 `@InjectQueue('mail')` 注入 queue，並呼叫 `queue.add('welcome', data)`。把 consumers 登記為 providers，並在 job 選項中設定重試和 backoff。Queues 需要一個長期運行的 worker 程序，因此不適用於 serverless 平台（見 Vercel 一節）。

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

為何這樣寫：

- Build stage 有 dev dependencies（Nest CLI、TypeScript、Prisma CLI）。`npm prune --omit=dev` 在 runtime stage 複製 `node_modules` 前把它們移除。Image 只包含編譯後的 JavaScript。
- `prisma generate` 會載入 `prisma7.config.ts`，而它需要 `DATABASE_URL`。build stage 透過 `ARG` 提供佔位值；產生 client 時不會連接資料庫，而 ARG 不會帶進 runtime image。
- Prisma 用戶端產生到 `src/generated`，所以 `nest build` 會把它編譯到 `dist`。請把 `@prisma/client` 和 `@prisma/adapter-pg` 保留在 `dependencies`。
- Migrations 需要 Prisma CLI，但 runtime image 已經沒有它。請以獨立的 release job 執行 `npx prisma migrate deploy`，例如以 `docker build --target build` 從 build stage 執行。
- `USER node` 放棄 root 權限。官方 Node images 內附這個用戶。
- `CMD` 的 exec 形式讓 Node 成為 PID 1，所以它直接收到 `SIGTERM`。配合 `enableShutdownHooks()`，Nest 會執行 `onModuleDestroy`（關閉 Prisma），而在 v12 Express adapter 會排清處理中的 requests。Load balancer 一方請參閱 [zero-downtime rolling deploys](/docs/cloud/aws/compute/zero-downtime-rolling-deploy)。

## 部署到 Vercel

Vercel 以零設定支援 NestJS。它會偵測 `src/main.ts`（或根目錄或 `src/` 中的 `app`、`index` 或 `server` 入口檔案），並把整個應用程式 build 成一個 Vercel Function。你保留 CLI 產生的 `bootstrap()` 函式和 `app.listen(process.env.PORT ?? 3000)` 呼叫。本機開發及以 CLI 部署需要 Vercel CLI 48.4.0 或以上。專案、環境及網域請參閱 [Deploying to Vercel](/docs/cloud/vercel/deploy)。

新專案預設使用 Fluid compute。當多個 requests 共用一個 function 實例時，Nest 會重用已建立的 DI container，所以 singletons 和連線池在這些 requests 之間得以保留。

注意事項：

- **一個 function，一套限制。** Vercel Functions 的限制適用於整個應用程式：未壓縮 bundle 250 MB，或使用 large functions（Beta，適用於合資格專案）時最多 5 GB。移除 controllers 和 providers 在執行時用不到的依賴。
- **Cold start 包括 Nest bootstrap。** Module 掃描、DI 和 async factories 都會在 cold start 時執行。讓 async factories 保持快速。
- **沒有背景工作。** 不要執行 BullMQ workers 或程序內排程器。請在 `vercel.json` 中使用 Vercel Schedules（Beta），它按 cron 規則呼叫一個路徑。它預設發送 `POST`（如路由需要，可把 `requestMethod` 設為 `GET`），並把 `CRON_SECRET` 作為 bearer token 發送，你的路由必須檢查它。
- **Streaming 計入執行時間。** Server-sent events 及其他串流回應受 function 的最長執行時間限制。
- **資料庫連線。** 多個實例可能開啟大量連線。請使用資料庫供應商提供的 pooled 連線字串。
- **兩層 middleware。** Vercel Routing Middleware 在 request 到達 function 前執行。Nest 的 middleware、guards 和 interceptors 在 function 內執行。
- **產生的用戶端。** `prisma generate` 必須在 Vercel build 期間執行。`"build": "prisma generate && nest build"` 這個 script 已經涵蓋。
- **Adapter。** Vercel 的 NestJS 指南只說明預設的 Express adapter。如要使用 Fastify 或 `NodeAdapter`，請先在 preview deployment 測試。

Vercel Functions 在 Fluid compute 下支援 WebSockets，但連線會在 function 的最長執行時間到達時關閉，而 Vercel 的指南沒有涵蓋 Nest gateways（socket.io）。如需長期連線的 sockets、長時間工作或 queue workers，請改用容器平台（上面的 Docker image）。

## NestJS、FastAPI 與 ASP.NET Core

三個框架以不同方式處理 DI。可與 [FastAPI](/docs/programming-langauge/python/fastapi) 及 [.NET service lifetimes](/docs/dotNet/service-lifetimes) 比較。

| 概念 | NestJS | FastAPI | ASP.NET Core |
| --- | --- | --- | --- |
| 登記 | `@Module()` 中的 `providers` | 無。依賴是傳給 `Depends()` 的函式 | `Program.cs` 中的 `IServiceCollection` |
| 解析依據 | 建構函式參數類型及 tokens | 函式參數 | 建構函式參數類型 |
| 每個應用程式一個 | `DEFAULT` scope | module 層級的物件或有快取的依賴 | `AddSingleton` |
| 每個 request 一個 | `Scope.REQUEST` | `Depends()` 的結果，預設在同一 request 內快取 | `AddScoped` |
| 每次新建 | `Scope.TRANSIENT`（每個使用者） | 自己呼叫 factory | `AddTransient`（每次解析） |
| 封裝 | 有明確 `exports` 的 modules | 無 | 預設無 |

最大的分別在於各自如何處理依賴短生命週期 service 的長生命週期 service。在 ASP.NET Core，捕獲 scoped service 的 singleton 是 captive dependency bug，`ValidateScopes` 就是用來捕捉它的。Nest 透過讓 request scope 具傳染性來避免這個 bug：所有依賴 request-scoped provider 的東西都會變成 request scoped。這樣安全，但可能在每個 request 都靜靜地重建依賴圖的一大部分。FastAPI 沒有 container 生命週期可以混淆，因為依賴只是普通的函式呼叫。

## 陷阱

1. **Provider 不在範圍內。** "Nest can't resolve dependencies" 代表缺少 `providers`、`imports` 或 `exports` 項目，或者被注入的 class 以 `import type` 引入。
2. **測試中的 global pipes 和 guards。** `app.useGlobal*()` 的登記不在 testing module 中。共用一個 setup 函式，或使用 `APP_*` tokens。
3. **Request scope 會擴散。** 依賴圖深處的一個 request-scoped provider 會令其使用者變成 request scoped。每個 request 的值請優先使用 `AsyncLocalStorage`。
4. **`forwardRef` 掩蓋設計問題。** 很多循環由 barrel files 造成。請抽出一個共用 provider。
5. **Whitelisting 會移除沒有 decorator 的欄位。** 每個 DTO 屬性至少需要一個 decorator，而 DTO 不可包含特權欄位。
6. **`latest` 上的 Prisma 8。** 在 Nest 文件涵蓋 Prisma 8 前，固定使用 `prisma@7` 和 `@prisma/client@7`。
7. **Nest 12 上的 Jest。** 需要 Node 24.9 或以上，而 `ts-jest` 暫未支援 TypeScript 7。新的 ESM 專案改用 Vitest。
8. **Fastify 綁定 localhost。** 在容器中傳入 `'0.0.0.0'`。
9. **Guard 次序。** `APP_GUARD` providers 按登記次序執行，並在以 `app.useGlobalGuards()` 加入的 guards 之前執行。認證必須在角色檢查之前。
10. **JWT 中過時的角色。** Claims 在 token 到期前一直有效。保持 access tokens 短效，或在每個 request 載入用戶。
11. **Shutdown hooks 需要主動開啟。** 沒有 `app.enableShutdownHooks()`，`onModuleDestroy` 永遠不會執行，收到 `SIGTERM` 時連線會被切斷。
12. **TypeORM 的 `synchronize: true`。** 切勿在 production 使用。
13. **Swagger plugin 與測試。** `ts-jest` 不會執行 CLI plugin，所以在測試中產生的文件缺少 metadata。
14. **`@Res()` 會切換到手動模式。** 除非傳入 `{ passthrough: true }`，否則 interceptors 和標準回應處理不再適用。
15. **Serverless 不是 worker。** Queues、排程器和長期連線的 WebSocket 需要長期運行的程序。

## 參考資料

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
