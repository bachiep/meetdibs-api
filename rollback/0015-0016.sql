-- Offline only. Stop writers and take a backup first. Run with ON_ERROR_STOP.
BEGIN;
LOCK TABLE kysely_migration, account_tokens, invitation_requests IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF (SELECT name FROM kysely_migration ORDER BY name DESC LIMIT 1) IS DISTINCT FROM '0016_invitation_requests' THEN
    RAISE EXCEPTION 'Expected migration 0016 at the head';
  END IF;
END $$;

-- Keep one link per account and purpose for the old writer.
WITH ranked AS (
  SELECT token_hash, row_number() OVER (
    PARTITION BY account_id, purpose ORDER BY expires_at DESC, source_email_id DESC
  ) AS position FROM account_tokens
)
DELETE FROM account_tokens t USING ranked r
WHERE t.token_hash = r.token_hash AND r.position > 1;

ALTER TABLE account_tokens DROP CONSTRAINT account_tokens_pkey,
  DROP COLUMN source_email_id, ADD PRIMARY KEY (account_id, purpose);
-- Active invitations still have asked_at. Withdrawn invitations lose their rate history.
DROP TABLE invitation_requests;
DELETE FROM kysely_migration WHERE name IN ('0015_reset_links', '0016_invitation_requests');
COMMIT;
