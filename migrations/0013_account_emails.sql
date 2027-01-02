-- Emails that belong to a person and to no company. Only meetdibs_platform may see them.
CREATE TABLE account_emails (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  account_id   uuid NOT NULL REFERENCES accounts (id) ON DELETE RESTRICT,
  type         text NOT NULL CONSTRAINT account_emails_type_check
               CHECK (type IN ('PASSWORD_RESET', 'PASSWORD_CHANGED', 'PASSWORD_CLOSED')),
  status       text NOT NULL DEFAULT 'PENDING' CONSTRAINT account_emails_status_check
               CHECK (status IN ('PENDING', 'SENT', 'FAILED', 'CANCELLED')),
  scheduled_at timestamptz NOT NULL,
  sent_at      timestamptz,
  attempts     integer NOT NULL DEFAULT 0 CONSTRAINT account_emails_attempts_check CHECK (attempts >= 0),
  last_error   text,
  created_at   timestamptz NOT NULL,
  CONSTRAINT account_emails_sent_check CHECK ((status = 'SENT') = (sent_at IS NOT NULL))
);
CREATE INDEX account_emails_pending_idx ON account_emails (scheduled_at) WHERE status = 'PENDING';
CREATE INDEX account_emails_account_idx ON account_emails (account_id, created_at);

-- What a link in an email proves. One of each kind for a person: a new link ends the one before.
CREATE TABLE account_tokens (
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE RESTRICT,
  purpose    text NOT NULL CONSTRAINT account_tokens_purpose_check CHECK (purpose IN ('RESET_PASSWORD')),
  -- SHA-256 of what is in the link; the link itself is never stored.
  token_hash bytea NOT NULL
    CONSTRAINT account_tokens_token_hash_key UNIQUE
    CONSTRAINT account_tokens_token_hash_check CHECK (octet_length(token_hash) = 32),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, purpose)
);

GRANT SELECT, INSERT, UPDATE ON account_emails TO meetdibs_platform;
GRANT SELECT, INSERT, UPDATE, DELETE ON account_tokens TO meetdibs_platform;
