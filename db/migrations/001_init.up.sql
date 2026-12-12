CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TYPE user_role AS ENUM ('passenger','operator','admin');
CREATE TYPE quota AS ENUM ('GENERAL','LADIES','SENIOR');
CREATE TYPE booking_status AS ENUM ('HELD','CONFIRMED','CANCELLED','EXPIRED');
CREATE TYPE waitlist_status AS ENUM ('WAITING','PROMOTED','CANCELLED');

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash text NOT NULL,
  role user_role NOT NULL DEFAULT 'passenger',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE refresh_tokens (
  token_hash text PRIMARY KEY,
  family_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX ON refresh_tokens (family_id);

CREATE TABLE routes (id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text NOT NULL UNIQUE);
CREATE TABLE stops (id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, code text NOT NULL UNIQUE, name text NOT NULL);
CREATE TABLE vehicles (id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, code text NOT NULL UNIQUE);
CREATE TABLE seats (
  id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  vehicle_id int NOT NULL REFERENCES vehicles,
  seat_no int NOT NULL,
  quota quota NOT NULL,
  UNIQUE (vehicle_id, seat_no)
);
CREATE TABLE trips (
  id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  route_id int NOT NULL REFERENCES routes,
  vehicle_id int NOT NULL REFERENCES vehicles,
  service_date date NOT NULL,
  departs_at timestamptz NOT NULL,
  UNIQUE (vehicle_id, departs_at)
);
CREATE INDEX ON trips (service_date);
CREATE TABLE trip_stops (
  trip_id int NOT NULL REFERENCES trips ON DELETE CASCADE,
  seq int NOT NULL CHECK (seq >= 1),
  stop_id int NOT NULL REFERENCES stops,
  PRIMARY KEY (trip_id, seq),
  UNIQUE (trip_id, stop_id)
);
CREATE INDEX ON trip_stops (stop_id, trip_id);
-- Per-trip seat rows: locks never serialize unrelated trips, and an allocation cannot name a foreign seat.
CREATE TABLE trip_seats (
  trip_id int NOT NULL REFERENCES trips ON DELETE CASCADE,
  seat_id int NOT NULL REFERENCES seats,
  quota quota NOT NULL,
  PRIMARY KEY (trip_id, seat_id)
);

CREATE TABLE bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users,
  trip_id int NOT NULL REFERENCES trips,
  from_seq int NOT NULL,
  to_seq int NOT NULL,
  status booking_status NOT NULL DEFAULT 'HELD',
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key),
  UNIQUE (id, trip_id),
  FOREIGN KEY (trip_id, from_seq) REFERENCES trip_stops (trip_id, seq),
  FOREIGN KEY (trip_id, to_seq) REFERENCES trip_stops (trip_id, seq),
  CHECK (from_seq < to_seq),
  CHECK (status <> 'HELD' OR expires_at IS NOT NULL)
);
CREATE INDEX ON bookings (user_id);
CREATE INDEX ON bookings (expires_at) WHERE status = 'HELD';

CREATE TABLE seat_allocations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trip_id int NOT NULL,
  seat_id int NOT NULL,
  -- An empty range overlaps nothing, so it must be rejected outright.
  span int4range NOT NULL CHECK (NOT isempty(span) AND lower(span) >= 1 AND NOT upper_inf(span)),
  booking_id uuid NOT NULL,
  status booking_status NOT NULL,
  FOREIGN KEY (trip_id, seat_id) REFERENCES trip_seats,
  FOREIGN KEY (booking_id, trip_id) REFERENCES bookings (id, trip_id),
  CONSTRAINT no_double_sell EXCLUDE USING gist (trip_id WITH =, seat_id WITH =, span WITH &&)
    WHERE (status IN ('HELD','CONFIRMED'))
);
CREATE INDEX ON seat_allocations (booking_id);

CREATE TABLE waitlist (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  position bigint GENERATED ALWAYS AS IDENTITY,
  trip_id int NOT NULL REFERENCES trips,
  user_id uuid NOT NULL REFERENCES users,
  from_seq int NOT NULL,
  to_seq int NOT NULL,
  status waitlist_status NOT NULL DEFAULT 'WAITING',
  booking_id uuid REFERENCES bookings,
  CHECK (from_seq < to_seq)
);
CREATE INDEX ON waitlist (trip_id, position) WHERE status = 'WAITING';

CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid,
  action text NOT NULL,
  entity text NOT NULL,
  entity_id text NOT NULL,
  before jsonb,
  after jsonb,
  at timestamptz NOT NULL DEFAULT now()
);
