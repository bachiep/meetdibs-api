-- Sign-in, audit log, base roles, and what the app account may do.

-- Kept apart from users so that reading a profile never loads a password hash.
CREATE TABLE user_credentials (
  user_id             uuid PRIMARY KEY REFERENCES users (id) ON DELETE RESTRICT,
  password_hash       text NOT NULL CONSTRAINT user_credentials_password_hash_check CHECK (password_hash LIKE '$argon2id$%'),
  -- Consecutive failures from anywhere; reset by a successful sign-in.
  failed_attempts     integer NOT NULL DEFAULT 0 CONSTRAINT user_credentials_failed_attempts_check CHECK (failed_attempts >= 0),
  password_changed_at timestamptz NOT NULL DEFAULT now()
);

-- Signing out, locking the account or changing the password deletes rows here.
CREATE TABLE sessions (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  -- SHA-256 of the cookie value; the value itself is never stored.
  token_hash bytea NOT NULL
    CONSTRAINT sessions_token_hash_key UNIQUE
    CONSTRAINT sessions_token_hash_check CHECK (octet_length(token_hash) = 32),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT sessions_expires_check CHECK (expires_at > created_at)
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

-- Append-only. details must not hold names, emails or addresses: rows cannot be anonymized later.
CREATE TABLE audit_logs (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  actor_id    uuid REFERENCES users (id) ON DELETE RESTRICT, -- null: a command run on the server
  action      text NOT NULL CONSTRAINT audit_logs_action_check CHECK (btrim(action) <> ''),
  target_type text NOT NULL CONSTRAINT audit_logs_target_type_check CHECK (btrim(target_type) <> ''),
  target_id   uuid NOT NULL,
  details     jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_target_idx ON audit_logs (target_type, target_id, created_at);
CREATE INDEX audit_logs_created_idx ON audit_logs (created_at);

INSERT INTO roles (code, name) VALUES
  ('ADMIN', 'Quản trị viên'),
  ('ORGANIZER', 'Người đặt lịch'),
  ('PARTICIPANT', 'Người tham dự');

-- The app account changes rows, never tables. DELETE is granted only where rows have no history to keep.
GRANT SELECT ON roles TO meetdibs_app;
GRANT SELECT, INSERT ON audit_logs TO meetdibs_app;
GRANT SELECT, INSERT, UPDATE ON
  departments, users, user_credentials, rooms, equipment_types, equipment, cancel_reasons,
  meetings, room_bookings, equipment_bookings, notifications
TO meetdibs_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON meeting_participants TO meetdibs_app;
GRANT SELECT, INSERT, DELETE ON user_roles, sessions TO meetdibs_app;
