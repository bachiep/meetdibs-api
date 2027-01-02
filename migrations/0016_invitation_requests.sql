-- An invitation can disappear before its rolling rate limit does.
CREATE TABLE invitation_requests (
  company_id uuid NOT NULL DEFAULT current_setting('app.company_id')::uuid REFERENCES companies (id),
  email_hash bytea NOT NULL CHECK (octet_length(email_hash) = 32),
  requested_at timestamptz NOT NULL
);
CREATE INDEX invitation_requests_window_idx ON invitation_requests (company_id, email_hash, requested_at);
CREATE INDEX invitation_requests_cleanup_idx ON invitation_requests (requested_at);

INSERT INTO invitation_requests (company_id, email_hash, requested_at)
SELECT company_id, sha256(convert_to(lower(btrim(email)), 'UTF8')), stamp
FROM invitations CROSS JOIN LATERAL unnest(asked_at) AS t(stamp)
WHERE stamp > now() - interval '1 hour';

ALTER TABLE invitation_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY company ON invitation_requests TO meetdibs_app
  USING (company_id = current_setting('app.company_id')::uuid);
CREATE POLICY platform ON invitation_requests TO meetdibs_platform USING (true);
GRANT SELECT, INSERT ON invitation_requests TO meetdibs_app;
GRANT SELECT (requested_at), DELETE ON invitation_requests TO meetdibs_platform;
