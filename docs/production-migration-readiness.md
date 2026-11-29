# Production migration audit — 29 November 2026

Production Supabase schema and migration history were checked through the configured direct connection. Three metadata-only Prisma resolutions were applied on 29 November 2026 after verifying their schema effects; no production application table was changed and refunds remain disabled.

- Initially 34 applied migrations, no unresolved failed migration; now 37 applied after recording three already-present Jarvis schema changes.
- Four refund release migrations pending: `20261128023000_paystack_refund_ledger`, `20261129104000_payment_idempotency`, `20261129104500_payment_ledger`, `20261129122000_refund_server_only_access`.
- Restored 12 missing historical migration directories to the isolated release checkout. Three of these Jarvis migrations were missing from production history despite their exact columns, indexes, constraint and enum values already existing; `prisma migrate resolve --applied` recorded those three after a live read-only preflight.
- The owning backend's `20260512030000_shopify_install_merchant_link` migration checksum differs from the applied production migration; its physical column, index and foreign key match. This remains a documented provenance exception.
- Existing public tables include `Payment`; refund, idempotency and payment-ledger tables are absent, so the four pending migrations do not collide by table name.
- Full ZAR10 sandbox refund is confirmed processed by Paystack and the Stackaura reconcile response; payment ledger posts balanced 1000 debit/credit once, with identical IDs on retry. 93 release tests passed.

## Disposable production-schema rehearsal

Exported production's public schema without rows into a private local dump, restored it to disposable PostgreSQL 17 database `sa_migration_audit_20261129`, and applied the exact four pending refund migration SQL files in order, each with `ON_ERROR_STOP=1` and a transaction. All four applied successfully. Verified all four new tables exist with row-level security enabled; the refund-to-payment composite foreign key, merchant foreign keys, idempotency uniqueness, positive refund amount and state checks, and expected indexes are present. No production schema or data was changed by this rehearsal.

An exact Prisma rehearsal on a separate data-free production-schema clone initially failed at the first unrecorded Jarvis migration with duplicate column `recoveryActionId`. After resolving the three verified Jarvis migrations as applied on the clone, `prisma migrate deploy` applied all four refund migrations and `prisma migrate status` reported the clone up to date. Production's post-repair `prisma migrate status` now lists only the four refund migrations as pending. Keep live refunds off until the production release and post-deploy checks are complete.

## Checksum mismatch resolution

The production checksum for `20260512030000_shopify_install_merchant_link` is `3badf5178366c2475b7f1c3124a5e2800e688f85618cf1317f38f000c618758e`; the only version in local Git history and all 16 current GitHub branches is `5d47f9b9be2da809d2d9fd2ea60e07a378df2a8c97ba4db1050fdbb95344187f`. A scan of 46 unreachable local Git blobs found no original. Production stores the checksum, not the original SQL, and its migration log has no SQL copy. The original byte sequence cannot be reconstructed from the checksum. The production column, index and foreign key match the local migration's intended schema. The local version is included in the complete release history; the data-free Prisma rehearsal demonstrated `migrate deploy` does not block on this already-applied checksum difference. Preserve the production checksum as provenance and document the exception; never fabricate a matching SQL file or overwrite the recorded checksum. If a historical backup yields the exact original, restore it in source control.
