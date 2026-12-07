BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(695814608172895013);
ALTER TABLE market_accounts.profiles
  ADD COLUMN IF NOT EXISTS display_name text CHECK (char_length(display_name) <= 80),
  ADD COLUMN IF NOT EXISTS provider_avatar_url text CHECK (octet_length(provider_avatar_url) <= 2048),
  ADD COLUMN IF NOT EXISTS avatar_color smallint NOT NULL DEFAULT floor(random()*8)::smallint CHECK (avatar_color BETWEEN 0 AND 7);
CREATE TABLE IF NOT EXISTS market_accounts.auth_accounts (
  issuer text NOT NULL,
  subject uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES market_accounts.profiles (user_id) ON DELETE CASCADE,
  PRIMARY KEY (issuer, subject)
);
CREATE INDEX IF NOT EXISTS market_auth_accounts_user_id_idx ON market_accounts.auth_accounts(user_id);
REVOKE ALL ON market_accounts.auth_accounts FROM PUBLIC;
COMMIT;
