# TowIt Payments

Payments service for **TowIt**, an Uber-style tow-truck hailing platform built by several teams.

This service handles all the money in the platform. It charges customers through Mercado Pago, pays tow-truck drivers, processes refunds and cancellations, and exposes a REST API that the other TowIt services call. It also has a web UI where users check their transactions and balance, and an admin panel for reverting transactions.

<!-- CI badge: add it here once .github/workflows/ci.yml exists -->

**Live demo:** https://payments-towit-six.vercel.app · **Test accounts:** [Try it](#try-it)

<!-- Demo GIF of the full payment flow: docs/demo.gif -->

**Stack:** Next.js 16 (App Router, Route Handlers, Server Components, Server Actions) · TypeScript · PostgreSQL (Neon) · Drizzle ORM · Clerk · Mercado Pago Checkout Pro + webhooks · Vitest · Vercel

---

## My role

I designed and built the payments service from start to finish: the data model and migrations, the REST API, the Mercado Pago integration and webhook processing, the user pages and the admin panel. Other teams built the customer, driver and control-plane services that call this API, so I worked out the contract (routes, payloads, status and error codes) with them as it evolved.

**Where to look first**

| What | Where |
|---|---|
| Webhook verification and payment state machine | [`src/app/api/webhook/mercadopago/route.ts`](src/app/api/webhook/mercadopago/route.ts) |
| Transactional business logic (row locks, balance updates) | [`src/services/`](src/services/) |
| Schema and partial unique indexes | [`src/db/schema.ts`](src/db/schema.ts), [`drizzle/`](drizzle/) |
| Service-to-service authentication | [`src/app/lib/auth.ts`](src/app/lib/auth.ts) |
| Encrypted session cookie (AES-256-GCM) | [`src/app/lib/crypto.ts`](src/app/lib/crypto.ts), [`src/app/api/auth/sync/route.ts`](src/app/api/auth/sync/route.ts) |

---

## Architecture

```mermaid
flowchart LR
    subgraph Others["Other TowIt services (other teams)"]
        CS["Customer service"]
        DS["Driver service"]
        CP["Control plane"]
    end

    subgraph Payments["Payments service (this repo, on Vercel)"]
        API["REST API<br/>/api/*"]
        WH["Webhook handler<br/>/api/webhook/mercadopago"]
        UI["Web UI + admin panel<br/>Server Components / Server Actions"]
        SVC["Service layer<br/>src/services"]
    end

    DB[("PostgreSQL<br/>Neon")]
    MP["Mercado Pago"]
    CLERK["Clerk<br/>auth + roles"]

    CS -->|API key| API
    DS -->|API key| API
    CP -->|API key| API
    API --> SVC
    UI --> SVC
    WH --> SVC
    SVC --> DB
    UI -->|create checkout preference| MP
    MP -->|signed webhook| WH
    WH -->|fetch payment| MP
    WH -->|payment status| CS
    UI -.->|session| CLERK
```

### Payment lifecycle

```mermaid
sequenceDiagram
    autonumber
    participant C as Customer service
    participant P as Payments service
    participant DB as PostgreSQL
    actor U as Customer (browser)
    participant MP as Mercado Pago

    C->>P: POST /api/payments {tripId, clerkId, amount}
    P->>DB: upsert user, insert payment (PENDING)
    P-->>C: 201 {transaction_id}

    U->>P: GET /payments/{tripId}
    P->>MP: create Checkout Pro preference<br/>(external_reference = transaction_id)
    P-->>U: page with the Mercado Pago button
    U->>MP: pays

    MP->>P: POST /api/webhook/mercadopago (x-signature, x-request-id)
    P->>P: verify HMAC-SHA256 signature
    P->>MP: GET payment by id (the webhook body is not trusted)
    P->>DB: BEGIN · SELECT … FOR UPDATE · check amount · apply state machine · COMMIT
    P->>C: POST /api/customer/trips/{tripId}/payment-confirmation {tripId, status}
    P-->>MP: 200 OK
```

After the trip, the other services either **disburse** the payment to the driver (`POST /api/disbursements`, minus the platform fee) or **refund** it to the customer (`POST /api/refunds`). Each trip can have only one of the two.

### Webhook state machine

Every notification triggers a fresh read of the payment from Mercado Pago. The handler applies what Mercado Pago reports at that moment, not what the notification body says, so duplicated or late notifications don't move a payment to an old state.

| Payment in DB | Mercado Pago reports | Result |
|---|---|---|
| `CANCELLED` | `approved` | **Late payment.** Links the Mercado Pago id and refunds the full amount to the customer's balance in the same DB transaction. |
| same status, same MP id | — | No-op (idempotent redelivery). |
| same status, different MP id | — | Links the new MP payment id and keeps the status. Does not notify. |
| any other | `approved` / `rejected` / `cancelled` / `refunded` / other | Moves to `COMPLETED` / `FAILED` / `FAILED` / `REFUNDED` / `PENDING` and notifies the customer service. |

### Data model

```mermaid
erDiagram
    users ||--o{ payments : pays
    users ||--o{ refunds : receives
    users ||--o{ disbursements : receives

    users {
        serial id_user PK
        varchar clerk_id UK "Clerk user id"
        numeric balance "numeric(12,2)"
        boolean is_banned
    }
    payments {
        uuid transaction_id PK
        varchar trip_id "one active per trip"
        int id_user FK
        numeric amount
        varchar external_id "Mercado Pago payment id"
        varchar status
        timestamp created_at
        timestamp updated_at
        timestamp deleted_at "soft delete"
    }
    refunds {
        uuid transaction_id PK
        varchar trip_id "one active per trip"
        int id_user FK
        numeric amount
        enum refund_type "TOTAL or PARTIAL"
        varchar status
        timestamp created_at
        timestamp deleted_at
    }
    disbursements {
        uuid transaction_id PK
        varchar trip_id "one active per trip"
        int id_user FK
        numeric amount "net, after fee"
        numeric platform_fee
        varchar status
        timestamp created_at
        timestamp deleted_at
    }
```

- **One active transaction of each type per trip.** Each table has a partial unique index, `UNIQUE (trip_id) WHERE deleted_at IS NULL`. Cancelled rows stay as history, and a trip can get a new payment after an admin cancels the old one.
- **Trips belong to other services.** `trip_id` is an opaque external id, with no foreign key.
- **Users are created lazily.** The first time a Clerk user id shows up (in an API call or a login), the service creates the user with an `INSERT … ON CONFLICT DO UPDATE … RETURNING`. Concurrent requests can't create duplicates, and this service doesn't need to sync with other services' user tables.
- Money is stored as `numeric(12,2)`.

---

## Engineering highlights

**Never trusting the webhook.** The handler checks Mercado Pago's `x-signature` (HMAC-SHA256 over `id`, `x-request-id` and `ts`) before it reads the body. It ignores legacy IPN calls and non-payment events. It then fetches the payment from Mercado Pago's API and compares the amount with the one in the database, so a forged or tampered notification can't change a payment.

**Concurrency control in the database, not in the application.** Any operation that depends on a trip's payment opens a transaction and locks the payment row (`SELECT … FOR UPDATE`) before checking for existing refunds or disbursements. That lock makes refunds and disbursements mutually exclusive, and makes two concurrent webhooks for the same payment run one after the other. Partial unique indexes are a second line of defense. A unique violation (`23505`) on a disbursement is mapped to `409 Conflict`.

**Late payments after a cancellation.** A customer can finish the Mercado Pago checkout after the payment was cancelled through the refunds endpoint. When Mercado Pago reports it as approved, the webhook links it and refunds the full amount to the customer in the same transaction.

**Balances change in the same transaction as the record that causes them.** Balance changes use SQL arithmetic (`balance = balance + x`) instead of reading the balance, changing it in JavaScript and writing it back. When an admin reverts a refund or a disbursement, the balance is adjusted back in the same transaction.

**Two authentication planes, kept separate.**
- *Service to service:* every `/api/*` route (except the webhook) requires the internal API key, sent as `Authorization: Bearer …` or `x-api-key`.
- *Users:* Clerk sessions. The Clerk user id is mapped to the internal user id once, and the mapping is cached in an httpOnly cookie encrypted with AES-256-GCM. The cookie is tied to the Clerk user, so a cookie from another session is rejected. Admin access is a Clerk role checked in the admin layout and again in every Server Action.

**Safe dynamic queries.** Filters and sorting go through a whitelist mapped to Drizzle query builders, and every query is parameterized. No SQL is built from strings.

---

## REST API

Base URL: `https://payments-towit-six.vercel.app`. All endpoints except the webhook require the internal API key:

```
Authorization: Bearer <INTERNAL_API_SECRET>      # or
x-api-key: <INTERNAL_API_SECRET>
```

| Method | Path | Body / params | Description |
|---|---|---|---|
| `POST` | `/api/payments` | `{ tripId, clerkId, amount }` | Creates a `PENDING` payment for a trip. |
| `GET` | `/api/payments` | query: see below | Lists payments, including cancelled ones. |
| `DELETE` | `/api/payments/{transactionId}` | — | Cancels (soft-deletes) a payment. Fails if the trip has an active refund or disbursement. |
| `POST` | `/api/refunds` | `{ tripId, clerkId, refundType: "TOTAL" \| "PARTIAL" }` | If the payment is `PENDING`, cancels it (200). If it is `COMPLETED`, refunds it to the customer's balance (201). |
| `GET` | `/api/refunds` | query: see below | Lists refunds. |
| `DELETE` | `/api/refunds/{transactionId}` | — | Reverts a refund and takes the amount back from the balance. |
| `POST` | `/api/disbursements` | `{ tripId, clerkId, feePercentage }` | Pays the driver the payment minus the platform fee (`feePercentage` from 0 to 99). |
| `GET` | `/api/disbursements` | query: see below | Lists disbursements. |
| `DELETE` | `/api/disbursements/{transactionId}` | — | Reverts a disbursement and takes the net amount back from the driver's balance. |
| `PATCH` | `/api/users` | `{ clerkId, isBanned }` | Bans or unbans a user. No new payments, refunds or disbursements can be created for a banned user. |
| `POST` | `/api/webhook/mercadopago` | Mercado Pago notification | Authenticated with an HMAC signature, not with the API key. |

**List query parameters:** `page` (default 1), `limit` (default 25), `search` (matches part of `trip_id` or `transaction_id`), `status` (`PENDING`, `COMPLETED`, `FAILED`, `REFUNDED`, `CANCELLED`), `sort` (`created_desc` (default), `created_asc`, `amount_desc`, `amount_asc`; payments also accept `updated_desc` and `updated_asc`).

List responses have this shape:

```json
{
  "data": [{ "transaction_id": "…", "trip_id": "…", "clerk_id": "…", "amount": "15000.50", "status": "COMPLETED", "created_at": "…" }],
  "meta": { "totalCount": 42, "page": 1, "limit": 25, "totalPages": 2 }
}
```

Older callers can still read the list from `payments` / `refunds` / `disbursements` and `hasNextPage`, which the responses also include.

**Errors** use the shape `{ "error": "<message>", "code": "<CODE>" }`:

| HTTP | Codes |
|---|---|
| 400 | `VALIDATION_ERROR`, `SERVER_ACTION_ERROR` (operation not allowed in the payment's current status) |
| 401 | `NOT_AUTHORIZED` |
| 403 | `BANNED_USER` (payments), `USER_BANNED` (refunds, disbursements) |
| 404 | `NOT_FOUND`, `PAYMENT_NOT_FOUND`, `REFUND_NOT_FOUND`, `DISBURSEMENT_NOT_FOUND` |
| 409 | `ACTIVE_PAYMENT_EXISTS`, `ACTIVE_REFUND_EXISTS`, `ACTIVE_DISBURSEMENT_EXISTS` |
| 500 | `SERVER_ERROR`, `DATABASE_ERROR` |

**Example:**

```bash
export BASE_URL="http://localhost:3000"
export INTERNAL_API_SECRET="<your key>"

curl -X POST "$BASE_URL/api/payments" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $INTERNAL_API_SECRET" \
  -d '{ "tripId": "TRP-TEST-001", "clerkId": "<clerk user id>", "amount": 15000.50 }'
```

---

## Try it

The live demo uses test accounts only. No real money is involved.

**Clerk test users** (password `iawuser#` for all of them):

| Role | Email |
|---|---|
| Customer (pays for trips) | `customerpayments+clerk_test@iaw.com` |
| Driver (receives disbursements) | `tower+clerk_test@iaw.com` |
| Admin (admin panel at `/admin`) | `admin+clerk_test@iaw.com` |

If Clerk asks for a verification code, use `424242` (Clerk test mode).

**Mercado Pago sandbox test user (fictitious money):**

| | |
|---|---|
| User | `TESTUSER2137522699836841910` |
| Password | `48gAECJIAG` |
| Verification code | `113372` |

**Test card:** `5031 7557 3453 0604`, expiry `11/30`, CVV `123`. The cardholder name must be **`APRO`** and the DNI `12345678` for the payment to be approved.

**Flow:** log in as the customer, open **My payments**, pick a `PENDING` payment and pay with the sandbox user and the test card. Mercado Pago sends you back to the payment page, which shows `COMPLETED` once the webhook has been processed. Then log in as the admin to see the transaction in the admin panel.

---

## Run locally

**Requirements:** Node.js 20.9+, pnpm (the version is pinned in `package.json`; a newer pnpm or Corepack switches to it), a [Neon](https://neon.tech) Postgres database (the free tier is enough), a Clerk development instance, and Mercado Pago test credentials.

```bash
pnpm install --frozen-lockfile
cp .env.example .env.local     # then fill in the values below
pnpm db:migrate                # apply the SQL migrations in ./drizzle
pnpm db:seed                   # optional: test data (development databases only)
pnpm dev                       # http://localhost:3000
```

`pnpm build` only runs `next build` and doesn't connect to the database (it only needs `DATABASE_URL` to be set). Migrations run on their own: locally with `pnpm db:migrate`, and on Vercel through the build command in [`vercel.json`](vercel.json) (`pnpm db:migrate && pnpm build`), so every deployment migrates the database of its own environment before building.

`pnpm db:seed` creates a customer and a driver (the Clerk ids in `SEED_CUSTOMER_CLERK_ID` and `SEED_DRIVER_CLERK_ID`) with payments in every status, a refund and two disbursements. It refuses to run on a database that already has other payments unless you pass `--force`.

| Variable | Description |
|---|---|
| `DATABASE_URL` | Postgres connection string (Neon, pooled). |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | Clerk keys. |
| `COOKIE_ENCRYPTION_KEY` | 32-byte key, base64-encoded: `openssl rand -base64 32`. |
| `INTERNAL_API_SECRET` | Shared secret between TowIt services, used in both directions: the other services send it to call this one, and this service sends it to the customer service (`X-Api-Key`). |
| `MP_ACCESS_TOKEN`, `MP_PUBLIC_KEY` | Mercado Pago credentials of the test **seller** account. |
| `MP_WEBHOOK_SECRET` | Webhook signing secret from the Mercado Pago dashboard. |
| `APP_URL` | Public base URL of this service. Used for the webhook `notification_url` and the checkout return URLs. Optional on Vercel: if it's not set, the app uses the production domain in Production and the branch URL in Preview. Required locally. |
| `CUSTOMER_SYSTEM_URL` | Optional. Base URL of the customer service. If it's not set, payment notifications are only logged (mock mode) and the payment page hides the link to the customer app. |
| `SEED_CUSTOMER_CLERK_ID`, `SEED_DRIVER_CLERK_ID` | Optional, only for `pnpm db:seed`. Clerk user ids that own the test data. Use your Clerk test users to see it in the UI. |

**Clerk session claims.** The app reads `role`, `email` and `fullName` from the session token. In the Clerk dashboard, go to *Sessions → Customize session token* and add:

```json
{
  "role": "{{user.public_metadata.role}}",
  "email": "{{user.primary_email_address}}",
  "fullName": "{{user.full_name}}"
}
```

To make a user an admin, set `{ "role": "admin" }` in their public metadata.

**Mercado Pago webhooks in local development.** Mercado Pago needs a public URL. Expose the dev server with a tunnel (for example `cloudflared tunnel --url http://localhost:3000` or `ngrok http 3000`), set `APP_URL` to the tunnel URL, and configure the webhook and its secret in the Mercado Pago dashboard.

---

## Testing

```bash
pnpm test:ci          # run the test suite once (Vitest)
pnpm test             # watch mode
pnpm lint             # ESLint
pnpm tsc --noEmit     # type check
```

The unit tests cover:

- The `POST` handlers of `/api/payments`, `/api/refunds` and `/api/disbursements`: authentication (401), payload validation (400), missing payments (404), conflicts with an active payment, refund or disbursement (409), the cancellation of a `PENDING` payment through `/api/refunds` (200) and the happy path (201). The happy-path tests check what gets written: the platform fee and net amount of a disbursement, and that refunds and disbursements change the balance but not the payment's status.
- `getAppUrl`, which picks the public URL for Mercado Pago's callbacks in each environment.

The database layer is mocked: the mocks copy the exact Drizzle query chains. Not covered yet: the `GET` and `DELETE` handlers, the admin Server Actions and the Mercado Pago webhook.

Next on the testing side: integration tests against a real PostgreSQL instance, to check the parts that mocks can't, such as row locks under concurrent requests, the partial unique indexes, and the migrations themselves.

---

## Design decisions

- **Only the other services create transactions.** The admin panel can browse and revert transactions but not create them. The payment flow starts in the other TowIt services, and creating transactions from here could leave the platform inconsistent. A payment can only be cancelled after the refund or disbursement on its trip has been reverted.
- **Refunds credit an internal wallet.** A refund (including the automatic refund of a late payment) credits the customer's balance in this service instead of calling Mercado Pago's refund API. That keeps the refund inside the same database transaction as the rest of the state change. Refunding through Mercado Pago is on the roadmap.
- **Payments are never overwritten by what happens next.** Refunds and disbursements are separate records with their own status, and the payment keeps the status Mercado Pago reported. That keeps the history easy to audit.
- **Soft deletes.** Cancelling something sets `deleted_at` and the `CANCELLED` status, and the row stays. The partial unique indexes only count active rows.
- **Own encrypted cookie instead of custom data in the Clerk JWT.** The internal user id only matters to this service, so it lives in this service's cookie and the shared identity token stays clean.
- **Server Components first.** Pages query the database on the server, and only interactive pieces (filters, admin actions, the Mercado Pago button) are client components.

---

## Roadmap

- **Reliable notifications to other services.** Today the customer service is notified once, on a best-effort basis. The plan is a transactional outbox: write the event in the same transaction as the status change, and have a worker retry with exponential backoff (at-least-once delivery).
- **Money in integer cents** for the platform fee calculation and the webhook amount check, so that `fee + net == amount` always holds.
- **Consistent `409` on every create endpoint** under concurrent requests, by mapping unique violations to conflicts everywhere.
- **Webhook hardening:** constant-time signature comparison, a timestamp window and a processed-events table to reject replays.
- **Schema validation with Zod** on every endpoint, with an OpenAPI spec and Swagger UI generated from the same schemas.
- **Local and CI infrastructure:** a configurable database driver (Neon serverless or `node-postgres`), `docker-compose` with Postgres, GitHub Actions (type check, lint, tests, migrations, secret scanning).
- **Observability:** structured JSON logs with a request id, and a `/api/health` endpoint.
- **Append-only ledger** for balance changes, so the balance can always be rebuilt and audited.
- **Partial refunds** (`PARTIAL` is accepted today but refunds the full amount) and per-service API keys.

---

## Project structure

```
src/
├── app/
│   ├── api/
│   │   ├── payments/              # POST, GET, DELETE /[transactionId]
│   │   ├── refunds/               # POST, GET, DELETE /[transactionId]
│   │   ├── disbursements/         # POST, GET, DELETE /[transactionId]
│   │   ├── users/                 # PATCH: ban / unban
│   │   ├── webhook/mercadopago/   # Mercado Pago notifications
│   │   └── auth/sync/             # creates the encrypted session cookie
│   ├── admin/                     # admin panel + Server Actions
│   ├── payments/ refunds/ disbursements/   # user pages
│   └── lib/                       # auth, crypto, Mercado Pago client
├── services/                      # business logic and DB transactions
├── db/                            # Drizzle schema, client, migration runner, seed
├── components/
├── types/
└── proxy.ts                       # Clerk middleware (Next.js 16 "proxy")
drizzle/                           # SQL migrations generated by drizzle-kit
```

---

## Context

Originally built for the *Ingeniería de Aplicaciones Web* course (IAW 2026) at Universidad Nacional del Sur, Bahía Blanca, Argentina. TowIt was split into independent services, each built by a different team. This repository is the payments service. The original course organization is [IAW-2026](https://github.com/IAW-2026), and the project description is on the [course site](https://iaw-2026.github.io/proyecto/).
