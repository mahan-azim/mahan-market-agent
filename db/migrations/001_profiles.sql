-- Mahan Market Agent: account storage foundation, PostgreSQL 13+.
-- Run with psql and ON_ERROR_STOP against the intended database only.
-- No data is imported, no login is enabled, and no secret is kept in Git.
-- Roles: 0 = user (default), 1 = admin (managed on the server only).
-- Avatar bytes live in private object storage, never in PostgreSQL.
-- Encode a candidate as WebP before checking the size (5000 bytes).
-- Do not automatically reduce dimensions: show preview and require confirmation.
-- A WebP that fits can exceed 96 px; decoder safety bounds are separate.

BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(695814608172895013);
CREATE SCHEMA IF NOT EXISTS market_accounts;
REVOKE ALL ON SCHEMA market_accounts FROM PUBLIC;

CREATE TABLE IF NOT EXISTS market_accounts.profiles (
  user_id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  username text CHECK (username IS NULL OR username ~ '^[A-Za-z0-9_]{3,30}$'),
  email text NOT NULL CHECK (
    octet_length(email) BETWEEN 3 AND 254
    AND email = btrim(email)
    AND position('@' IN email) > 1
  ),
  email_verified_at timestamptz,
  role smallint NOT NULL DEFAULT 0 CHECK (role IN (0,1)),
  chat_id bigint,
  telegram_chat_id bigint,
  bale_chat_id bigint,
  avatar_bytes integer CHECK (avatar_bytes BETWEEN 1 AND 5000),
  avatar_version uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT profiles_avatar_fields_consistent CHECK (
    (avatar_bytes IS NULL) = (avatar_version IS NULL)
  )
);
-- A profile URL uses user_id; the avatar key is generated from user_id and
-- avatar_version. No mutable username or full image URL in stored file paths.
CREATE UNIQUE INDEX IF NOT EXISTS market_profiles_username_key
  ON market_accounts.profiles (lower(username)) WHERE username IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS market_profiles_email_key
  ON market_accounts.profiles (lower(email));

CREATE TABLE IF NOT EXISTS market_accounts.oauth_identities (
  provider text NOT NULL CHECK (provider IN ('google','github','microsoft','apple')),
  issuer text NOT NULL CHECK (octet_length(issuer) BETWEEN 1 AND 512),
  subject text NOT NULL CHECK (octet_length(subject) BETWEEN 1 AND 512),
  user_id uuid NOT NULL REFERENCES market_accounts.profiles (user_id) ON DELETE CASCADE,
  linked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, issuer, subject)
);
-- Link by verified provider identity, not merely by matching email.
-- Store no OAuth access tokens, refresh tokens, passwords or provider secrets here.
CREATE INDEX IF NOT EXISTS market_oauth_identities_user_id_idx
  ON market_accounts.oauth_identities (user_id);

REVOKE ALL ON market_accounts.profiles, market_accounts.oauth_identities FROM PUBLIC;
COMMIT;

