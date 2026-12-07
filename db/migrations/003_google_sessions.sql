BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(695814608172895013);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='market_accounts'
             AND table_name='auth_accounts' AND column_name='subject' AND data_type='uuid') THEN
    ALTER TABLE market_accounts.auth_accounts ALTER COLUMN subject TYPE text USING subject::text;
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS market_accounts.google_login_flows (
  cookie_hash text PRIMARY KEY, state text NOT NULL, verifier text NOT NULL,
  nonce text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS market_google_flow_expiry ON market_accounts.google_login_flows(expires_at);
CREATE TABLE IF NOT EXISTS market_accounts.google_web_sessions (
  cookie_hash text PRIMARY KEY, issuer text NOT NULL, subject text NOT NULL,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (issuer,subject) REFERENCES market_accounts.auth_accounts(issuer,subject) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS market_google_session_expiry ON market_accounts.google_web_sessions(expires_at);
REVOKE ALL ON market_accounts.google_login_flows, market_accounts.google_web_sessions FROM PUBLIC;
COMMIT;
