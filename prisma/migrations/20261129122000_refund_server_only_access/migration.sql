-- These tables are accessed only by the backend database owner, never by Data API clients.
ALTER TABLE "PaystackRefund" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PaystackRefundOutbox" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "IdempotencyKey" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LedgerEntry" ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE client_role TEXT;
BEGIN
  FOR client_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated') LOOP
    EXECUTE format('REVOKE ALL ON TABLE "PaystackRefund", "PaystackRefundOutbox", "IdempotencyKey", "LedgerEntry" FROM %I', client_role);
  END LOOP;
END $$;
