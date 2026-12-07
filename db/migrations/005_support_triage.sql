BEGIN;
SET LOCAL lock_timeout='5s';
SELECT pg_advisory_xact_lock(695814608172895013);
ALTER TABLE market_support.tickets
  ADD COLUMN IF NOT EXISTS triage text CHECK (triage IN ('guidance','suspected_bug','unclear')),
  ADD COLUMN IF NOT EXISTS triage_reply text CHECK (char_length(triage_reply) <= 650);
CREATE INDEX IF NOT EXISTS market_support_triage_time ON market_support.tickets(triage,created_at);
COMMIT;
