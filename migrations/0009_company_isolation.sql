-- Second step after 0008: from here on every row belongs to one company and PostgreSQL refuses to
-- show it to another. The code before this migration cannot run on the result, on purpose.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'meetdibs_platform') THEN
    RAISE EXCEPTION 'The database account meetdibs_platform does not exist. README.md says how to add it.';
  END IF;
END $$;

-- ---------- Accounts ----------
-- The code before may have added or anonymized people since 0008.
UPDATE users SET account_id = NULL WHERE anonymized_at IS NOT NULL AND account_id IS NOT NULL;
DELETE FROM accounts AS a WHERE NOT EXISTS (SELECT 1 FROM users AS u WHERE u.account_id = a.id);
INSERT INTO accounts (email)
SELECT email FROM users WHERE account_id IS NULL AND anonymized_at IS NULL;
UPDATE users AS u SET account_id = a.id
FROM accounts AS a
WHERE u.account_id IS NULL AND u.anonymized_at IS NULL AND lower(u.email) = lower(a.email);
ALTER TABLE users ADD CONSTRAINT users_account_check CHECK ((account_id IS NULL) = (anonymized_at IS NOT NULL));

-- A password belongs to the person, whichever companies they work for.
ALTER TABLE user_credentials ADD COLUMN account_id uuid REFERENCES accounts (id) ON DELETE RESTRICT;
UPDATE user_credentials AS c SET account_id = u.account_id FROM users AS u WHERE u.id = c.user_id;
DELETE FROM user_credentials WHERE account_id IS NULL; -- anonymized people cannot sign in
ALTER TABLE user_credentials DROP COLUMN user_id, ADD PRIMARY KEY (account_id);

-- Everyone signs in once more.
DELETE FROM sessions;
ALTER TABLE sessions
  DROP COLUMN user_id,
  ADD COLUMN account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE RESTRICT;
CREATE INDEX sessions_account_idx ON sessions (account_id);

-- ---------- The first company ----------
DO $$
DECLARE
  wanted text := lower(btrim(current_setting('app.first_owner_email', true)));
  person record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users) THEN
    -- Nothing here yet: `create-admin` adds the first company together with its owner.
    DELETE FROM house_rules;
    DELETE FROM equipment_types;
    DELETE FROM companies;
    RETURN;
  END IF;
  IF coalesce(wanted, '') = '' THEN
    RAISE EXCEPTION 'FIRST_OWNER_EMAIL is not set. It names the administrator who will own the company.';
  END IF;
  -- The messages leave the address out, because they end up in logs.
  SELECT u.id, u.status, EXISTS (
    SELECT 1 FROM user_roles AS ur JOIN roles AS r ON r.id = ur.role_id
    WHERE ur.user_id = u.id AND r.code = 'ADMIN'
  ) AS is_admin
  INTO person FROM users AS u WHERE lower(u.email) = wanted;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FIRST_OWNER_EMAIL does not belong to anyone.';
  ELSIF NOT person.is_admin THEN
    RAISE EXCEPTION 'The person in FIRST_OWNER_EMAIL is not an administrator.';
  ELSIF person.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'The administrator in FIRST_OWNER_EMAIL is not active.';
  END IF;
  UPDATE companies SET owner_id = person.id;
END $$;

-- ---------- Unique within one company ----------
ALTER TABLE departments
  DROP CONSTRAINT departments_name_key,
  ADD CONSTRAINT departments_name_key UNIQUE (company_id, name),
  ADD CONSTRAINT departments_company_key UNIQUE (company_id, id);

DROP INDEX users_email_lower_key;
CREATE UNIQUE INDEX users_email_lower_key ON users (company_id, lower(email));
ALTER TABLE users
  ADD CONSTRAINT users_account_key UNIQUE (company_id, account_id),
  ADD CONSTRAINT users_company_key UNIQUE (company_id, id);
CREATE INDEX users_account_idx ON users (account_id); -- the companies of one person

DROP INDEX rooms_name_lower_key;
CREATE UNIQUE INDEX rooms_name_lower_key ON rooms (company_id, lower(name));
ALTER TABLE rooms ADD CONSTRAINT rooms_company_key UNIQUE (company_id, id);

ALTER TABLE equipment_types
  DROP CONSTRAINT equipment_types_name_key,
  DROP CONSTRAINT equipment_types_code_key,
  ADD CONSTRAINT equipment_types_name_key UNIQUE (company_id, name),
  ADD CONSTRAINT equipment_types_code_key UNIQUE (company_id, code),
  ADD CONSTRAINT equipment_types_company_key UNIQUE (company_id, id);

DROP INDEX equipment_asset_code_lower_key;
CREATE UNIQUE INDEX equipment_asset_code_lower_key ON equipment (company_id, lower(asset_code));
DROP INDEX equipment_serial_number_key;
CREATE UNIQUE INDEX equipment_serial_number_key ON equipment (company_id, lower(brand), lower(serial_number))
  NULLS NOT DISTINCT WHERE serial_number IS NOT NULL;
ALTER TABLE equipment ADD CONSTRAINT equipment_company_key UNIQUE (company_id, id);

ALTER TABLE notifications
  DROP CONSTRAINT notifications_dedupe_key_key,
  ADD CONSTRAINT notifications_dedupe_key_key UNIQUE (company_id, dedupe_key);

-- One text for each company instead of one for the installation.
ALTER TABLE house_rules DROP COLUMN id, ADD PRIMARY KEY (company_id);

-- ---------- Foreign keys that carry the company ----------
-- PostgreSQL checks foreign keys without looking at the policies below, so a key on the id alone
-- would let a meeting point at a room of another company.
ALTER TABLE room_bookings DROP CONSTRAINT room_bookings_meeting_time_fkey;
ALTER TABLE equipment_bookings DROP CONSTRAINT equipment_bookings_meeting_time_fkey;
ALTER TABLE meetings
  DROP CONSTRAINT meetings_time_key,
  ADD CONSTRAINT meetings_time_key UNIQUE (company_id, id, start_at, end_at),
  ADD CONSTRAINT meetings_company_key UNIQUE (company_id, id),
  DROP CONSTRAINT meetings_organizer_id_fkey,
  DROP CONSTRAINT meetings_cancelled_by_fkey,
  ADD CONSTRAINT meetings_organizer_id_fkey FOREIGN KEY (company_id, organizer_id)
    REFERENCES users (company_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT meetings_cancelled_by_fkey FOREIGN KEY (company_id, cancelled_by)
    REFERENCES users (company_id, id) ON DELETE RESTRICT;

ALTER TABLE users
  DROP CONSTRAINT users_department_id_fkey,
  ADD CONSTRAINT users_department_id_fkey FOREIGN KEY (company_id, department_id)
    REFERENCES departments (company_id, id) ON DELETE RESTRICT;

ALTER TABLE user_roles
  DROP CONSTRAINT user_roles_user_id_fkey,
  DROP CONSTRAINT user_roles_granted_by_fkey,
  ADD CONSTRAINT user_roles_user_id_fkey FOREIGN KEY (company_id, user_id)
    REFERENCES users (company_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT user_roles_granted_by_fkey FOREIGN KEY (company_id, granted_by)
    REFERENCES users (company_id, id) ON DELETE RESTRICT;

ALTER TABLE equipment
  DROP CONSTRAINT equipment_equipment_type_id_fkey,
  DROP CONSTRAINT equipment_fixed_room_id_fkey,
  ADD CONSTRAINT equipment_equipment_type_id_fkey FOREIGN KEY (company_id, equipment_type_id)
    REFERENCES equipment_types (company_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT equipment_fixed_room_id_fkey FOREIGN KEY (company_id, fixed_room_id)
    REFERENCES rooms (company_id, id) ON DELETE RESTRICT;

ALTER TABLE meeting_participants
  DROP CONSTRAINT meeting_participants_meeting_id_fkey,
  DROP CONSTRAINT meeting_participants_user_id_fkey,
  ADD CONSTRAINT meeting_participants_meeting_id_fkey FOREIGN KEY (company_id, meeting_id)
    REFERENCES meetings (company_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT meeting_participants_user_id_fkey FOREIGN KEY (company_id, user_id)
    REFERENCES users (company_id, id) ON DELETE RESTRICT;

ALTER TABLE room_bookings
  DROP CONSTRAINT room_bookings_room_id_fkey,
  DROP CONSTRAINT room_bookings_checked_in_by_fkey,
  ADD CONSTRAINT room_bookings_room_id_fkey FOREIGN KEY (company_id, room_id)
    REFERENCES rooms (company_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT room_bookings_checked_in_by_fkey FOREIGN KEY (company_id, checked_in_by)
    REFERENCES users (company_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT room_bookings_meeting_time_fkey FOREIGN KEY (company_id, meeting_id, start_at, end_at)
    REFERENCES meetings (company_id, id, start_at, end_at) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE equipment_bookings
  DROP CONSTRAINT equipment_bookings_equipment_id_fkey,
  ADD CONSTRAINT equipment_bookings_equipment_id_fkey FOREIGN KEY (company_id, equipment_id)
    REFERENCES equipment (company_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT equipment_bookings_meeting_time_fkey FOREIGN KEY (company_id, meeting_id, start_at, end_at)
    REFERENCES meetings (company_id, id, start_at, end_at) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE notifications
  DROP CONSTRAINT notifications_user_id_fkey,
  DROP CONSTRAINT notifications_meeting_id_fkey,
  ADD CONSTRAINT notifications_user_id_fkey FOREIGN KEY (company_id, user_id)
    REFERENCES users (company_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT notifications_meeting_id_fkey FOREIGN KEY (company_id, meeting_id)
    REFERENCES meetings (company_id, id) ON DELETE RESTRICT;

ALTER TABLE audit_logs
  DROP CONSTRAINT audit_logs_actor_id_fkey,
  ADD CONSTRAINT audit_logs_actor_id_fkey FOREIGN KEY (company_id, actor_id)
    REFERENCES users (company_id, id) ON DELETE RESTRICT;

ALTER TABLE house_rules
  DROP CONSTRAINT house_rules_updated_by_fkey,
  ADD CONSTRAINT house_rules_updated_by_fkey FOREIGN KEY (company_id, updated_by)
    REFERENCES users (company_id, id) ON DELETE RESTRICT;

-- Deferred, because a company and its owner are added together and each needs the other.
ALTER TABLE companies
  ALTER COLUMN owner_id SET NOT NULL,
  ADD CONSTRAINT companies_owner_fkey FOREIGN KEY (id, owner_id)
    REFERENCES users (company_id, id) DEFERRABLE INITIALLY DEFERRED;

-- ---------- Who may do what ----------
-- meetdibs_app sees one company, the one set on its connection. meetdibs_platform signs people in
-- and opens companies; it has no right on rooms, meetings or bookings.
REVOKE ALL ON user_credentials, sessions FROM meetdibs_app;
GRANT SELECT, UPDATE (name, updated_at) ON companies TO meetdibs_app;

GRANT SELECT ON roles TO meetdibs_platform;
GRANT SELECT, INSERT ON accounts, companies, users, user_roles TO meetdibs_platform;
GRANT SELECT, INSERT, UPDATE ON user_credentials TO meetdibs_platform;
GRANT SELECT, INSERT, DELETE ON sessions TO meetdibs_platform;
GRANT INSERT ON equipment_types, house_rules, audit_logs TO meetdibs_platform;

ALTER TABLE companies ENABLE ROW LEVEL SECURITY;
CREATE POLICY company ON companies TO meetdibs_app USING (id = current_setting('app.company_id')::uuid);
CREATE POLICY platform ON companies TO meetdibs_platform USING (true);

-- Without a company on the connection the setting is missing, so a query fails instead of showing
-- everything. The owner of the tables is not held back: it only runs migrations, and one that
-- silently saw no rows would be worse.
DO $$
DECLARE
  relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY['users', 'user_roles', 'equipment_types', 'house_rules', 'audit_logs'] LOOP
    EXECUTE format('CREATE POLICY platform ON %I TO meetdibs_platform USING (true)', relation_name);
  END LOOP;
  FOREACH relation_name IN ARRAY ARRAY[
    'departments', 'users', 'user_roles', 'rooms', 'equipment_types', 'equipment',
    'meetings', 'meeting_participants', 'room_bookings', 'equipment_bookings',
    'notifications', 'audit_logs', 'house_rules'
  ] LOOP
    EXECUTE format(
      $sql$ALTER TABLE %I ALTER COLUMN company_id SET DEFAULT current_setting('app.company_id')::uuid,
        ENABLE ROW LEVEL SECURITY$sql$, relation_name
    );
    EXECUTE format(
      $sql$CREATE POLICY company ON %I TO meetdibs_app
        USING (company_id = current_setting('app.company_id')::uuid)$sql$, relation_name
    );
  END LOOP;
END $$;
