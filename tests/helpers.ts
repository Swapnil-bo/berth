import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { migrate } from '../scripts/migrate.js';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://berth:berth@localhost:5432/berth_test';
export const config = {
  DATABASE_URL: url,
  REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
  JWT_SECRET: 'test-secret-test-secret-test-secret',
  PORT: 0,
  NODE_ENV: 'test' as const,
};
export const DATE = '2027-01-01';

/** Empty schema plus one trip AA -> BB -> CC -> DD with `seats` general seats (trip id 1). */
export async function freshDb(seats = 2) {
  const db = new pg.Pool({ connectionString: url });
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(url);
  await db.query(`
    INSERT INTO routes (name) VALUES ('test');
    INSERT INTO stops (code, name) VALUES ('AA','A'),('BB','B'),('CC','C'),('DD','D');
    INSERT INTO vehicles (code) VALUES ('V');
    INSERT INTO seats (vehicle_id, seat_no, quota)
      SELECT 1, n, 'GENERAL' FROM generate_series(1, ${Number(seats)}) n;
    INSERT INTO trips (route_id, vehicle_id, service_date, departs_at)
      VALUES (1, 1, '${DATE}', '${DATE}T06:00:00Z');
    INSERT INTO trip_stops SELECT 1, id, id FROM stops;
    INSERT INTO trip_seats SELECT 1, id, quota FROM seats;`);
  return db;
}

/** Inserts a booking directly, bypassing the app. */
export async function insertBooking(
  db: pg.Pool,
  b: { seat: number; from: number; to: number; status: 'HELD' | 'CONFIRMED'; ttl?: number },
) {
  await db.query(
    `WITH u AS (
       INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id
     ), bk AS (
       INSERT INTO bookings (user_id, trip_id, from_seq, to_seq, status,
                             idempotency_key, request_hash, expires_at)
       SELECT id, 1, $3, $4, $5::booking_status, $2, 'x', now() + make_interval(secs => $6) FROM u
       RETURNING id
     )
     INSERT INTO seat_allocations (trip_id, seat_id, span, booking_id, status)
     SELECT 1, $7, int4range($3, $4), id, $5::booking_status FROM bk`,
    [`${randomUUID()}@test.dev`, randomUUID(), b.from, b.to, b.status, b.ttl ?? 300, b.seat],
  );
}
