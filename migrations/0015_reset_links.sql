-- A delivery retry replaces only the link for that specific email.
ALTER TABLE account_tokens
  ADD COLUMN source_email_id uuid NOT NULL DEFAULT uuidv7(),
  DROP CONSTRAINT account_tokens_pkey,
  ADD PRIMARY KEY (account_id, purpose, source_email_id);
