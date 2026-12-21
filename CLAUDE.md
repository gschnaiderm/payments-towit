@AGENTS.md

# CLAUDE.md

Guidance for Claude Code and other coding agents working in this repository. Architecture, the API and setup are covered in [README.md](README.md); this file covers how to work on the code without breaking it.

## Project

Payments service of TowIt, an Uber-style tow-truck platform built by several teams. This repo is **only the payments service**. The customer, driver and control-plane services belong to other teams and call this API in production, so **the API contract is shared**.

Stack: Next.js 16 App Router (Route Handlers, Server Components, Server Actions) · TypeScript strict · PostgreSQL on Neon via Drizzle ORM · Clerk · Mercado Pago Checkout Pro + webhooks · Vitest · Vercel.

## Commands

Use **pnpm**. The version is pinned in `package.json` (`packageManager`): a newer pnpm switches to it on its own. There is no npm lockfile.

| Task | Command |
|---|---|
| Install | `pnpm install --frozen-lockfile` |
| Dev server | `pnpm dev` |
| Type check | `pnpm tsc --noEmit` |
| Lint | `pnpm lint` |
| Tests (single run) | `pnpm test:ci` |
| One test file | `pnpm vitest run src/app/api/payments/route.test.ts` |
| Generate a migration from `schema.ts` | `pnpm db:generate` |
| Apply migrations | `pnpm db:migrate` |
| Load test data into a dev database | `pnpm db:seed` |

A change is done when `pnpm tsc --noEmit`, `pnpm lint` (0 errors) and `pnpm test:ci` pass.

Things to know:
- `pnpm build` is just `next build`: it doesn't run migrations or connect to the database, but `DATABASE_URL` must be set (any value) because `src/db/index.ts` checks it on import. On Vercel, `vercel.json` sets the build command to `pnpm db:migrate && pnpm build`, so each deployment migrates the database of its own environment. To check types, use `tsc`, not `build`.
- `db:migrate`, `db:seed`, `drizzle.config.ts` and `next dev` read `.env.local`.
- Don't use `db:push`. Change `src/db/schema.ts`, run `db:generate`, and commit the generated SQL in `drizzle/`.

## Code map

| Path | What it does |
|---|---|
| `src/app/api/**/route.ts` | REST API for the other services. Thin handlers: authenticate, validate, call a service, map the result to HTTP. |
| `src/services/*.service.ts` | Business logic and DB transactions: list queries, create, cancel and revert. |
| `src/app/api/webhook/mercadopago/route.ts` | Mercado Pago webhook: signature check, re-fetch from MP, payment state machine. |
| `src/app/lib/auth.ts` | `authenticateRequest()` (API key) and `ReadCookieUserInformation()` (UI session). |
| `src/app/lib/crypto.ts` | AES-256-GCM encryption for the `payments_internal_session` cookie. |
| `src/app/api/auth/sync/route.ts` | Maps the Clerk user to the internal user, sets the encrypted cookie and redirects. |
| `src/app/admin/actions.ts` | Admin Server Actions (revert transactions). |
| `src/db/schema.ts`, `drizzle/` | Drizzle schema and generated SQL migrations. |
| `vercel.json` | Vercel build command: `pnpm db:migrate && pnpm build`. |
| `src/db/queries/users.ts` | `getPaymentsUser(clerkId)`: race-free upsert that creates users lazily. |
| `src/proxy.ts` | Clerk middleware. Next.js 16 renamed `middleware.ts` to `proxy.ts`. |
| `src/types/error.ts` | `ActionErrorCode`: every error `code` the API can return. |

## Authentication

There are three separate mechanisms. Don't mix them.

1. **Service to service:** `authenticateRequest(req)` checks `INTERNAL_API_SECRET` from `Authorization: Bearer …` or `x-api-key`. `src/proxy.ts` leaves `/api/(.*)` public, so **every new route under `src/app/api/` has to call `authenticateRequest` itself, as its first step**. The only exceptions are the webhook and `auth/sync`.
2. **Mercado Pago:** HMAC-SHA256 over `id:{data.id};request-id:{x-request-id};ts:{ts};` with `MP_WEBHOOK_SECRET`.
3. **Users:** a Clerk session plus the encrypted cookie that caches the internal `id_user`. Admin means `sessionClaims.role === "admin"`. `admin/layout.tsx` only protects the pages, so **every Server Action has to check the role again**.

Redirect targets that come from user input (like `callback` in `auth/sync`) must be internal relative paths: they start with `/` and not with `//`.

## Invariants (don't break these)

- **One active payment, refund and disbursement per trip.** This is enforced by partial unique indexes, `UNIQUE (trip_id) WHERE deleted_at IS NULL`. Don't turn them into plain unique constraints.
- **Lock first, then check, then write.** Anything that depends on a trip's payment runs in `db.transaction`, locks the payment row with `SELECT … FOR UPDATE`, then checks for active refunds or disbursements, then writes. That lock is what makes refunds and disbursements mutually exclusive.
- **Balances change in SQL, in the same transaction** as the record that causes the change: `` set({ balance: sql`${users.balance} + ${x}` }) ``. Never read the balance, change it in JS and write it back.
- **Soft delete only.** Cancelling sets `deleted_at` and `status: "CANCELLED"`. Never hard-delete payments, refunds or disbursements.
- **Webhook:** verify the signature before reading the body. Re-fetch the payment from Mercado Pago (`Payment.get`) instead of trusting the payload, and check the amount against the DB. Keep the state machine branches: late-payment auto-refund, idempotent no-op, silent relink, standard update. Return non-2xx only when Mercado Pago should retry.
- **Money:** columns are `numeric(12,2)` and Drizzle returns them as strings. Don't add float columns. Write new money math in integer cents.
- **Dynamic queries:** sorting and filtering go through a `switch` whitelist into Drizzle helpers. Use the `sql` template only with interpolated values, never with concatenated strings.
- **A payment's status reflects Mercado Pago.** Refunds and disbursements are separate records and don't change the payment's status.

## API contract

- Other teams call these endpoints. **Don't change routes, request field names, status codes or error `code`s without flagging it and asking first.** Additive changes are fine.
- Request bodies use camelCase (`tripId`, `clerkId`, `amount`, `refundType`, `feePercentage`, `isBanned`). Responses use the DB's snake_case columns (`transaction_id`, `trip_id`, `clerk_id`, …).
- Errors are `{ error: string, code: ActionErrorCode }`. Add new codes to `src/types/error.ts`.
- List endpoints return `data` + `meta`, plus the legacy keys (`payments` / `refunds` / `disbursements` + `hasNextPage`). The pages in this repo read the legacy keys. Keep both until every caller has been checked.
- When the contract changes, update the API section of `README.md` in the same PR.

## Conventions

- **English** for code, comments, logs, API messages and docs. Some Spanish is left in the codebase: translate it in any file you touch.
- No `any`. For rows use the aliases in `src/db/schema.ts` (`PaymentRow`, `RefundRow`, `DisbursementRow`, `UserRow`, all `typeof <table>.$inferSelect`). For a Drizzle transaction use `Tx` from `@/db`.
- Next.js 16: `params` and `searchParams` are Promises, so `await` them. Import `Link` from `next/link`. Before using a Next API, check `node_modules/next/dist/docs/` (see AGENTS.md).
- Path alias: `@/*` → `src/*`.
- Keep route handlers thin. Logic that the API and the admin panel share goes in `src/services/`, like `cancelPaymentSafely`, which both use.
- Git: one branch and one PR per change. Small commits with Conventional Commits in English (`feat:`, `fix:`, `test:`, `refactor:`, `docs:`, `ci:`, `chore:`).

## Testing

- Vitest in the `node` environment. Tests sit next to the code as `*.test.ts` under `src/`.
- `src/db/index.ts` throws on import when there is no DB URL, so unit tests have to `vi.mock("@/db")`. The mocks copy the exact Drizzle chain (`select().from().where().limit().for()`): **if you change a query's chain, update its mock**.
- When a test and the code disagree, decide whether the test is out of date or caught a bug, and explain it in the PR. Don't just change the assertion until it passes.
- For Mercado Pago, mock only the SDK's `Payment.get`, not the webhook logic.
- Locks, unique indexes and migrations can't be tested with mocks. Use integration tests against a real Postgres for those (planned: CI Postgres service / testcontainers).

## Database

- The runtime uses `@neondatabase/serverless` (WebSocket `Pool`), and `src/db/migrate.ts` uses `neon-http`. Today that means a Neon database. Plain local Postgres isn't supported yet.
- Migrations in `drizzle/` are append-only: never edit one that has been applied. **Ask before writing a migration that drops or rewrites data.**
- `src/db/seed.ts` (`pnpm db:seed`) loads a consistent set of test data. It refuses to run on a database that already has other payments unless you pass `--force`. Update it when the schema changes.

## Safety

- Don't read, print or edit real `.env*` files. Only `.env.example`. A new env var goes in `.env.example` and in the README's variables table.
- No secrets in code, docs, tests, fixtures or commit messages. Examples use `$INTERNAL_API_SECRET` and `$BASE_URL`.
- Keep the **Mercado Pago sandbox test user and test card** in the README's "Try it" section. They are fictitious money, and reviewers need them to test the flow.
- `PLAN-*.md` files are local working notes. If one exists, follow its current phase, and never commit it.
