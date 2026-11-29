# Paystack refund ledger integration

Updated 29 November 2026. Staging partial and full refunds were processed and reconciled against Paystack test mode. Production activation remains pending. No live refunds have been executed.

## Implemented

- Prisma models and migration: `prisma/migrations/20261128023000_paystack_refund_ledger/migration.sql`. Adds merchant-bound refund records, request attribution, stable idempotency/provider references, original test/live mode, cumulative reservation budget and a transactional outbox. Composite payment/merchant foreign key protects database ownership. Application transactions lock the original payment while reserving partial/full amounts; ambiguous and failed reservations retain their budget.
- `RefundsModule` is imported by `PaymentsModule`, reusing PrismaService's existing PostgreSQL pool. It resolves only the owning merchant's decrypted Paystack key; there is no platform-key fallback.
- Session-authorized endpoints under the existing global API prefix: `POST /refunds/paystack`, `GET /refunds/paystack/:id`, `POST /refunds/paystack/:id/reconcile`. OWNER or ADMIN membership in an active merchant is required. The merchant header is checked against authenticated memberships. Requests cannot set merchant identity, credentials or payment mode in their body.
- Original mode is derived from stored Paystack verification/webhook evidence and rechecked under the payment lock. Missing, conflicting or live mode is rejected by the sandbox endpoint. Mode is persisted with the reservation, protecting retries if merchant configuration later changes.
- Creates verify the original provider transaction and returned refund identity, currency, amount and environment. HTTP 409 reconciles the original reference. Only processed means success; pending, processing, needs_attention, failed and unknown remain distinct states. Outbox records are written atomically with state changes; delayed updates cannot regress processed refunds.

## Activation gates

Refund endpoints use explicit environment/mode gates: non-production requires `PAYSTACK_REFUNDS_ENABLED=sandbox` and original test payments; production requires `PAYSTACK_REFUNDS_ENABLED=live` and original live payments. Missing or invalid configuration disables refunds. Merchant session authorization, active OWNER/ADMIN membership, original mode, and merchant-specific matching credentials are always required. Set the flag to `disabled` to disable execution. The generic boolean gateway adapter remains disabled; these routes use the asynchronous lifecycle service.

The four pending refund migrations passed on a data-free copy of the production schema. The release also includes complete historical migration files. Three Jarvis migrations whose effects already existed in production were recorded as applied after schema verification; production Prisma status now lists only the four refund migrations as pending. An older Shopify migration has an unrecoverable checksum provenance difference, but its schema effects match and an exact Prisma deployment rehearsal completed successfully without modifying that recorded checksum. Do not copy staging records or credentials into production. The outbox is a durable audit of refund changes; downstream delivery and Shopify integration remain unimplemented. Reconciliation is currently explicit through the authenticated endpoint, with failed and ambiguous requests retaining their reserved budget.

## Sandbox request contract

Session cookie: existing authenticated merchant session. Headers: `x-stackaura-merchant-id` for an authorized active merchant and stable `idempotency-key`. POST JSON: `{ "paymentId": "<existing test payment>", "amountCents": 500 }`. Amounts are positive integer subunits, bounded by the original payment less all reserved refunds. A full refund is the full original payment amount when no earlier refunds exist; refunding a remaining balance after a partial refund is a separate partial request. Reusing a key with a different payment, amount or mode is a conflict. Responses contain only refund ID, payment ID, amount, currency, mode and state.

The request's user ID is retained for audit. Provider references and credentials are not returned to the browser. Never use live keys or construct paid test records on production for testing.

## Isolated validation completed

- 46 targeted tests passed: 26 provider/ledger/service unit tests, 11 HTTP authorization/validation/disable-gate checks and 9 real PostgreSQL lifecycle/concurrency checks.
- PostgreSQL 17.7 ran only on localhost:56439 in a disposable `/tmp` directory. Tests created a random schema with minimal owning Merchant/Payment fixture tables, applied the actual refund migration and dropped that schema. This validates the new DDL and ledger behavior against PostgreSQL; it does not replay all existing application migrations.
- Real concurrent tests: 20 partial refund reservations compete for a 1,000-subunit payment, with exactly 10 accepted at 100 each; 12 identical concurrent requests produce one reservation; combined full/partial budgets stay bounded. Tests also verify tenant isolation, mode binding, terminal-state protection, atomic rollback when outbox insertion fails and recovery of accepted-but-timed-out provider requests.
- All provider HTTP responses were mocked. No Paystack account credentials or real financial transactions were used.
- Production-source TypeScript build check passed (`tsc --noEmit --incremental false -p tsconfig.build.json`); Prisma schema validation passed. Full-project type checking includes existing unrelated spec errors, so the production build configuration is the scoped compile gate.

## Reproduce tests

Run the three `src/gateways/paystack-refund.*.spec.ts` suites and `src/refunds/refunds.controller.spec.ts` with the repository Jest runner. The PostgreSQL suite skips unless `REFUND_TEST_DATABASE_URL` points to localhost:56439 with user `refund_test`; use only a disposable database. Run `src/refunds/refunds.postgres.spec.ts` explicitly with that variable. The HTTP suite binds only localhost on an ephemeral port.

The validation runtime used pinned npm package `@embedded-postgres/darwin-arm64@17.7.0-beta.16` under `/tmp`, with its packaged library symlinks restored from `native/pg-symlinks.json`. This dependency was not added to the application or installed globally.

## Remaining before production enablement

Review provider permissions and refund responsibility. Add operational reconciliation scheduling, webhook-triggered authoritative refetch, and an idempotent outbox delivery worker with leases/retries. Review failed/needs-attention handling, reserved-budget release policy and alerting. Current implementation conservatively retains all reserved amounts and does not automate failed-provider refund retries.

The outbox currently persists events without delivering them. No Shopify Payments Apps API call or checkout/refund integration is enabled; those remain gated on Shopify access and approved contracts. Production enablement requires a separate reviewed change and live verification.

Sources checked: https://paystack.com/docs/payments/refunds/ and https://paystack.com/docs/api/refund/.
