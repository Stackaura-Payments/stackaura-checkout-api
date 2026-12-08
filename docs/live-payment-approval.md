# Live payment approval

Stackaura issues a test key at standard signup. Live key issuance and live gateway session creation require an active workspace, a business verification record with status `VERIFIED`, and a current approval in the live Sumsub level for an active owner of that workspace. A sandbox result and a submitted business profile do not satisfy these checks. Existing keys cannot create live gateway sessions without both approvals. Stored checkout redirects also require approval unless the server recorded a test session or can identify it as a legacy test redirect.

The merchant submits the business profile in the dashboard. An authorised Stackaura reviewer records the decision in **Admin → Business verification**. The API requires an active platform admin with a verified Google or Apple identity, or an active platform admin whose immutable user ID is explicitly provisioned in the server-only `STACKAURA_BUSINESS_REVIEWER_USER_IDS` setting. Each decision records the reviewer, prior status, reason and time in the same transaction as the status change. Sumsub supplies the identity decision. Provider approval and settlement remain separate from Stackaura’s gate.

Previously shared provider links remain subject to the provider’s own expiry and cancellation controls. The Stackaura gate prevents new live sessions and blocks reissuing stored live redirects to unapproved workspaces.

## Isolated staging test

Use a fresh PostgreSQL cluster on `127.0.0.1:56440`, with user `approval_staging` and database `postgres`. Set `DATABASE_URL` and `DIRECT_URL` to `postgresql://approval_staging@127.0.0.1:56440/postgres?schema=public`. Apply `npx prisma migrate deploy`, then run `npm test -- --runInBand src/business-verification/live-payment-approval.postgres.spec.ts`. The suite runs the payment and checkout API on loopback, uses real database records, and stubs Sumsub and the gateway adapter. It never submits a provider payment.
