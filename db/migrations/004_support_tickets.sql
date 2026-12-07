BEGIN;
SET LOCAL lock_timeout='5s';
SELECT pg_advisory_xact_lock(695814608172895013);
CREATE SCHEMA IF NOT EXISTS market_support;
REVOKE ALL ON SCHEMA market_support FROM PUBLIC;
CREATE TABLE IF NOT EXISTS market_support.tickets (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('problem','support')),
  message text NOT NULL CHECK (char_length(message) BETWEEN 12 AND 2000),
  contact text CHECK (octet_length(contact) <= 254),
  created_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','reviewing','closed'))
);
CREATE INDEX IF NOT EXISTS market_support_ticket_state_time ON market_support.tickets(state,created_at);
REVOKE ALL ON market_support.tickets FROM PUBLIC;
COMMIT;
