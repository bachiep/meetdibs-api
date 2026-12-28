-- Core schema: people, rooms, equipment, meetings, bookings, notifications.
-- All instants are timestamptz. Meeting ranges are half-open: [start_at, end_at).

CREATE EXTENSION IF NOT EXISTS btree_gist; -- lets GiST compare uuid with "="

-- ---------- People ----------
CREATE TABLE departments (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  name       text NOT NULL CONSTRAINT departments_name_key UNIQUE,
  status     text NOT NULL DEFAULT 'ACTIVE' CONSTRAINT departments_status_check CHECK (status IN ('ACTIVE', 'INACTIVE')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE roles (
  id   uuid PRIMARY KEY DEFAULT uuidv7(),
  code text NOT NULL CONSTRAINT roles_code_key UNIQUE,
  name text NOT NULL
);

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  department_id uuid REFERENCES departments (id) ON DELETE RESTRICT,
  email         text NOT NULL,
  full_name     text NOT NULL CONSTRAINT users_full_name_check CHECK (btrim(full_name) <> ''),
  status        text NOT NULL DEFAULT 'PENDING' CONSTRAINT users_status_check CHECK (status IN ('PENDING', 'ACTIVE', 'LOCKED', 'INACTIVE')),
  deactivated_at timestamptz,
  anonymized_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_deactivated_check CHECK ((status = 'INACTIVE') = (deactivated_at IS NOT NULL)),
  CONSTRAINT users_anonymized_check CHECK (anonymized_at IS NULL OR status = 'INACTIVE')
);
CREATE UNIQUE INDEX users_email_lower_key ON users (lower(email));

CREATE TABLE user_roles (
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  role_id    uuid NOT NULL REFERENCES roles (id) ON DELETE RESTRICT,
  granted_at timestamptz NOT NULL DEFAULT now(),
  granted_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  PRIMARY KEY (user_id, role_id)
);

-- ---------- Rooms and equipment ----------
CREATE TABLE rooms (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  name        text NOT NULL CONSTRAINT rooms_name_key UNIQUE,
  location    text,
  capacity    integer NOT NULL CONSTRAINT rooms_capacity_check CHECK (capacity > 0),
  description text,
  -- Printed in the room's QR code. Random (never uuidv7, which is guessable); reset with SET check_in_code = DEFAULT.
  check_in_code text NOT NULL DEFAULT replace(gen_random_uuid()::text, '-', '')
    CONSTRAINT rooms_check_in_code_key UNIQUE
    CONSTRAINT rooms_check_in_code_check CHECK (char_length(check_in_code) >= 32),
  status      text NOT NULL DEFAULT 'ACTIVE' CONSTRAINT rooms_status_check CHECK (status IN ('ACTIVE', 'MAINTENANCE', 'INACTIVE')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE equipment_types (
  id   uuid PRIMARY KEY DEFAULT uuidv7(),
  name text NOT NULL CONSTRAINT equipment_types_name_key UNIQUE
);

CREATE TABLE equipment (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  equipment_type_id uuid NOT NULL REFERENCES equipment_types (id) ON DELETE RESTRICT,
  fixed_room_id     uuid REFERENCES rooms (id) ON DELETE RESTRICT,
  asset_code        text NOT NULL CONSTRAINT equipment_asset_code_key UNIQUE,
  name              text NOT NULL,
  status            text NOT NULL DEFAULT 'ACTIVE' CONSTRAINT equipment_status_check CHECK (status IN ('ACTIVE', 'MAINTENANCE', 'INACTIVE')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX equipment_type_idx ON equipment (equipment_type_id);
CREATE INDEX equipment_fixed_room_idx ON equipment (fixed_room_id) WHERE fixed_room_id IS NOT NULL;

-- ---------- Meetings ----------
CREATE TABLE cancel_reasons (
  id     uuid PRIMARY KEY DEFAULT uuidv7(),
  code   text NOT NULL CONSTRAINT cancel_reasons_code_key UNIQUE,
  name   text NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE' CONSTRAINT cancel_reasons_status_check CHECK (status IN ('ACTIVE', 'INACTIVE'))
);

CREATE TABLE meetings (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  organizer_id     uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  title            text NOT NULL CONSTRAINT meetings_title_check CHECK (btrim(title) <> '' AND char_length(title) <= 200),
  description      text CONSTRAINT meetings_description_check CHECK (char_length(description) <= 2000),
  expected_attendees integer NOT NULL CONSTRAINT meetings_expected_attendees_check CHECK (expected_attendees > 0),
  start_at         timestamptz NOT NULL,
  end_at           timestamptz NOT NULL,
  status           text NOT NULL DEFAULT 'SCHEDULED' CONSTRAINT meetings_status_check CHECK (status IN ('SCHEDULED', 'CANCELLED')),
  cancel_reason_id uuid REFERENCES cancel_reasons (id) ON DELETE RESTRICT,
  cancelled_by     uuid REFERENCES users (id) ON DELETE RESTRICT,
  cancelled_at     timestamptz,
  cancel_note      text,
  version          integer NOT NULL DEFAULT 1,
  -- Idempotency: a retried create request finds the meeting it already made. The hash detects a reused key.
  request_key      text,
  request_hash     text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meetings_time_key UNIQUE (id, start_at, end_at),
  CONSTRAINT meetings_request_key UNIQUE (organizer_id, request_key),
  CONSTRAINT meetings_request_check CHECK ((request_key IS NULL) = (request_hash IS NULL)),
  CONSTRAINT meetings_duration_check CHECK (
    end_at >= start_at + interval '15 minutes' AND end_at <= start_at + interval '8 hours'
  ),
  CONSTRAINT meetings_cancel_check CHECK (
    CASE WHEN status = 'CANCELLED'
      THEN num_nonnulls(cancel_reason_id, cancelled_by, cancelled_at) = 3
      ELSE num_nonnulls(cancel_reason_id, cancelled_by, cancelled_at, cancel_note) = 0
    END
  )
);
CREATE INDEX meetings_organizer_start_idx ON meetings (organizer_id, start_at);

CREATE TABLE meeting_participants (
  meeting_id   uuid NOT NULL REFERENCES meetings (id) ON DELETE RESTRICT,
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  response     text NOT NULL DEFAULT 'PENDING' CONSTRAINT meeting_participants_response_check CHECK (response IN ('PENDING', 'ACCEPTED', 'DECLINED')),
  responded_at timestamptz,
  invited_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (meeting_id, user_id),
  CONSTRAINT meeting_participants_responded_check CHECK ((response = 'PENDING') = (responded_at IS NULL))
);
CREATE INDEX meeting_participants_user_idx ON meeting_participants (user_id);

-- ---------- Bookings ----------
-- start_at/end_at repeat the meeting time on purpose: EXCLUDE only sees columns of its own table.
-- The composite foreign key keeps both copies equal.
CREATE TABLE room_bookings (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  meeting_id     uuid NOT NULL CONSTRAINT room_bookings_meeting_key UNIQUE,
  room_id        uuid NOT NULL REFERENCES rooms (id) ON DELETE RESTRICT,
  start_at       timestamptz NOT NULL,
  end_at         timestamptz NOT NULL,
  status         text NOT NULL DEFAULT 'CONFIRMED' CONSTRAINT room_bookings_status_check CHECK (status IN ('CONFIRMED', 'CHECKED_IN', 'CHECKED_OUT', 'NO_SHOW', 'CANCELLED')),
  checked_in_at  timestamptz,
  checked_in_by  uuid REFERENCES users (id) ON DELETE RESTRICT,
  checked_out_at timestamptz,
  released_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT room_bookings_meeting_time_fkey FOREIGN KEY (meeting_id, start_at, end_at)
    REFERENCES meetings (id, start_at, end_at) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT room_bookings_time_check CHECK (end_at > start_at),
  CONSTRAINT room_bookings_state_check CHECK (
    (checked_in_at IS NOT NULL) = (status IN ('CHECKED_IN', 'CHECKED_OUT'))
    AND (checked_out_at IS NOT NULL) = (status = 'CHECKED_OUT')
    AND (released_at IS NOT NULL) = (status IN ('CHECKED_OUT', 'NO_SHOW', 'CANCELLED'))
  ),
  CONSTRAINT room_bookings_no_overlap EXCLUDE USING gist (
    room_id WITH =, tstzrange(start_at, end_at, '[)') WITH &&
  ) WHERE (status IN ('CONFIRMED', 'CHECKED_IN'))
);
CREATE INDEX room_bookings_room_start_idx ON room_bookings (room_id, start_at);
CREATE INDEX room_bookings_release_idx ON room_bookings (start_at) WHERE status = 'CONFIRMED';

CREATE TABLE equipment_bookings (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  meeting_id   uuid NOT NULL,
  equipment_id uuid NOT NULL REFERENCES equipment (id) ON DELETE RESTRICT,
  start_at     timestamptz NOT NULL,
  end_at       timestamptz NOT NULL,
  status       text NOT NULL DEFAULT 'RESERVED' CONSTRAINT equipment_bookings_status_check CHECK (status IN ('RESERVED', 'RELEASED')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT equipment_bookings_meeting_equipment_key UNIQUE (meeting_id, equipment_id),
  CONSTRAINT equipment_bookings_meeting_time_fkey FOREIGN KEY (meeting_id, start_at, end_at)
    REFERENCES meetings (id, start_at, end_at) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT equipment_bookings_time_check CHECK (end_at > start_at),
  CONSTRAINT equipment_bookings_no_overlap EXCLUDE USING gist (
    equipment_id WITH =, tstzrange(start_at, end_at, '[)') WITH &&
  ) WHERE (status = 'RESERVED')
);

-- ---------- Notifications (written in the business transaction, sent after commit) ----------
CREATE TABLE notifications (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  meeting_id   uuid REFERENCES meetings (id) ON DELETE RESTRICT,
  channel      text NOT NULL DEFAULT 'EMAIL' CONSTRAINT notifications_channel_check CHECK (channel IN ('EMAIL', 'IN_APP')),
  type         text NOT NULL,
  dedupe_key   text NOT NULL CONSTRAINT notifications_dedupe_key_key UNIQUE,
  payload      jsonb NOT NULL DEFAULT '{}',
  status       text NOT NULL DEFAULT 'PENDING' CONSTRAINT notifications_status_check CHECK (status IN ('PENDING', 'SENT', 'FAILED', 'CANCELLED')),
  scheduled_at timestamptz NOT NULL DEFAULT now(),
  sent_at      timestamptz,
  attempts     integer NOT NULL DEFAULT 0 CONSTRAINT notifications_attempts_check CHECK (attempts >= 0),
  last_error   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notifications_sent_check CHECK ((status = 'SENT') = (sent_at IS NOT NULL))
);
CREATE INDEX notifications_pending_idx ON notifications (scheduled_at) WHERE status = 'PENDING';
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at);

