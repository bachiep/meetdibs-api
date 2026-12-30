-- Expand first. The previous application still creates users without accounts and uses
-- the original credentials and sessions. A later migration will cut over to accounts.
CREATE TABLE companies (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  name                text NOT NULL CHECK (btrim(name) <> ''),
  status              text NOT NULL DEFAULT 'PENDING'
                      CHECK (status IN ('PENDING', 'ACTIVE', 'REJECTED', 'SUSPENDED', 'CLOSED')),
  status_before_close text CHECK (status_before_close IN ('PENDING', 'ACTIVE', 'SUSPENDED')),
  -- At cutover the operator supplies the owner and a composite FK checks membership.
  owner_id            uuid,
  max_users           integer NOT NULL DEFAULT 30 CHECK (max_users > 0),
  max_rooms           integer NOT NULL DEFAULT 10 CHECK (max_rooms > 0),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  approved_at         timestamptz,
  rejected_at         timestamptz,
  suspended_at        timestamptz,
  closed_at           timestamptz,
  CONSTRAINT companies_closed_check CHECK (
    (status = 'CLOSED') = (closed_at IS NOT NULL)
    AND (status = 'CLOSED') = (status_before_close IS NOT NULL)
  )
);

CREATE TABLE accounts (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  email      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX accounts_email_lower_key ON accounts (lower(email));

-- The installer must explicitly identify the owner at cutover, even with a single admin.
INSERT INTO companies (id, name, status, approved_at)
VALUES ('00000000-0000-7000-8000-000000000001', 'Công ty mẫu', 'ACTIVE', now());

-- A constant default covers old rows and writes made by the previous application.
DO $$
DECLARE
  relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'departments', 'users', 'user_roles', 'rooms', 'equipment_types', 'equipment',
    'meetings', 'meeting_participants', 'room_bookings', 'equipment_bookings',
    'notifications', 'audit_logs', 'house_rules'
  ] LOOP
    EXECUTE format(
      'ALTER TABLE %I ADD COLUMN company_id uuid NOT NULL DEFAULT %L REFERENCES companies (id) ON DELETE RESTRICT',
      relation_name, '00000000-0000-7000-8000-000000000001'
    );
  END LOOP;
END $$;

ALTER TABLE users ADD COLUMN account_id uuid REFERENCES accounts (id) ON DELETE RESTRICT;

INSERT INTO accounts (email) SELECT email FROM users WHERE anonymized_at IS NULL;
UPDATE users AS u SET account_id = a.id
FROM accounts AS a
WHERE u.anonymized_at IS NULL AND lower(u.email) = lower(a.email);
