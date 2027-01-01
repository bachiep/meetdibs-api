-- People who were asked to join a company. They become users only when they accept (BR-44); the row
-- is deleted then, and when it is withdrawn, because nobody else needs the address after that.
CREATE TABLE invitations (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  company_id    uuid NOT NULL DEFAULT current_setting('app.company_id')::uuid
                REFERENCES companies (id) ON DELETE RESTRICT,
  email         text NOT NULL CONSTRAINT invitations_email_check CHECK (btrim(email) <> ''),
  roles         text[] NOT NULL CONSTRAINT invitations_roles_check
                CHECK (cardinality(roles) > 0 AND roles <@ ARRAY['ADMIN', 'ORGANIZER', 'PARTICIPANT']),
  department_id uuid,
  invited_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL,
  -- Counted from when the email goes out.
  expires_at    timestamptz NOT NULL,
  -- SHA-256 of what is in the link; empty until the email goes out.
  token_hash    bytea
    CONSTRAINT invitations_token_hash_key UNIQUE
    CONSTRAINT invitations_token_hash_check CHECK (octet_length(token_hash) = 32),
  -- When somebody asked for the email to be sent, for the limit of each hour.
  asked_at      timestamptz[] NOT NULL,
  status        text NOT NULL DEFAULT 'PENDING' CONSTRAINT invitations_status_check
                CHECK (status IN ('PENDING', 'SENT', 'FAILED')),
  scheduled_at  timestamptz NOT NULL,
  sent_at       timestamptz,
  attempts      integer NOT NULL DEFAULT 0 CONSTRAINT invitations_attempts_check CHECK (attempts >= 0),
  last_error    text,
  CONSTRAINT invitations_sent_check CHECK ((status = 'SENT') = (sent_at IS NOT NULL)),
  CONSTRAINT invitations_department_id_fkey FOREIGN KEY (company_id, department_id)
    REFERENCES departments (company_id, id) ON DELETE RESTRICT,
  CONSTRAINT invitations_invited_by_fkey FOREIGN KEY (company_id, invited_by)
    REFERENCES users (company_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX invitations_email_lower_key ON invitations (company_id, lower(email));
CREATE INDEX invitations_pending_idx ON invitations (company_id, scheduled_at) WHERE status = 'PENDING';

ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
CREATE POLICY company ON invitations TO meetdibs_app
  USING (company_id = current_setting('app.company_id')::uuid);
CREATE POLICY platform ON invitations TO meetdibs_platform USING (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON invitations TO meetdibs_app;

-- Accepting happens before the person is in the company, so meetdibs_platform does it. Somebody who
-- left and comes back gets their old profile again.
GRANT SELECT, DELETE ON invitations TO meetdibs_platform;
GRANT UPDATE (status, deactivated_at, department_id, updated_at) ON users TO meetdibs_platform;
GRANT DELETE ON user_roles TO meetdibs_platform;

-- Who agreed to which version of the privacy notice. Only ever added to.
CREATE TABLE privacy_consents (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  account_id  uuid NOT NULL REFERENCES accounts (id) ON DELETE RESTRICT,
  version     text NOT NULL CONSTRAINT privacy_consents_version_check CHECK (btrim(version) <> ''),
  accepted_at timestamptz NOT NULL,
  CONSTRAINT privacy_consents_account_version_key UNIQUE (account_id, version)
);
GRANT SELECT, INSERT ON privacy_consents TO meetdibs_platform;
