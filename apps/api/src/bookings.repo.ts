import type pg from 'pg';
import type { Span } from './span.js';

/** Flips stale holds overlapping this span, so they stop blocking the constraint. */
export async function expireStaleHolds(c: pg.PoolClient, tripId: number, span: Span) {
  // Locking in id order stops two expirers from deadlocking each other.
  await c.query(
    `WITH stale AS (
       SELECT id FROM bookings
       WHERE trip_id = $1 AND status = 'HELD' AND expires_at <= now()
         AND int4range(from_seq, to_seq) && $2::int4range
       ORDER BY id FOR UPDATE
     ), flipped AS (
       UPDATE bookings b SET status = 'EXPIRED' FROM stale WHERE b.id = stale.id RETURNING b.id
     )
     UPDATE seat_allocations a SET status = 'EXPIRED' FROM flipped WHERE a.booking_id = flipped.id`,
    [tripId, span.range],
  );
}

export async function insertHold(
  c: pg.PoolClient,
  b: {
    userId: string;
    tripId: number;
    span: Span;
    key: string;
    hash: string;
    ttlSeconds: number;
  },
): Promise<{ id: string; expiresAt: Date }> {
  const { rows } = await c.query(
    `INSERT INTO bookings
       (user_id, trip_id, from_seq, to_seq, idempotency_key, request_hash, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7))
     RETURNING id, expires_at AS "expiresAt"`,
    [b.userId, b.tripId, b.span.fromSeq, b.span.toSeq, b.key, b.hash, b.ttlSeconds],
  );
  return rows[0];
}

/** Picks and locks one seat that looks free. The exclusion constraint has the final say. */
export async function lockFreeSeat(
  c: pg.PoolClient,
  q: { tripId: number; span: Span; seatId?: number; exclude: number[]; skipLocked: boolean },
): Promise<number | null> {
  // NO KEY UPDATE: seat pickers block each other, but not foreign key checks.
  const { rows } = await c.query(
    `SELECT ts.seat_id AS "seatId" FROM trip_seats ts
     WHERE ts.trip_id = $1
       AND ($3::int IS NULL OR ts.seat_id = $3)
       AND ts.seat_id <> ALL($4::int[])
       AND NOT EXISTS (
         SELECT 1 FROM seat_allocations a
         WHERE a.trip_id = ts.trip_id AND a.seat_id = ts.seat_id
           AND a.status IN ('HELD', 'CONFIRMED') AND a.span && $2::int4range
       )
     ORDER BY ts.seat_id
     LIMIT 1
     FOR NO KEY UPDATE OF ts ${q.skipLocked ? 'SKIP LOCKED' : ''}`,
    [q.tripId, q.span.range, q.seatId ?? null, q.exclude],
  );
  return rows[0]?.seatId ?? null;
}

export async function insertAllocation(
  c: pg.PoolClient,
  a: { tripId: number; seatId: number; span: Span; bookingId: string },
) {
  await c.query(
    `INSERT INTO seat_allocations (trip_id, seat_id, span, booking_id, status)
     VALUES ($1, $2, $3::int4range, $4, 'HELD')`,
    [a.tripId, a.seatId, a.span.range, a.bookingId],
  );
}

export async function findBooking(db: pg.Pool, id: string) {
  const { rows } = await db.query<{ userId: string; status: string; live: boolean }>(
    `SELECT user_id AS "userId", status, (status = 'HELD' AND expires_at > now()) AS live
     FROM bookings WHERE id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

/** One statement, so booking and allocation flip together. False if the hold is gone. */
export async function confirmHold(db: pg.Pool, id: string) {
  const { rowCount } = await db.query(
    `WITH paid AS (
       UPDATE bookings SET status = 'CONFIRMED', expires_at = NULL
       WHERE id = $1 AND status = 'HELD' AND expires_at > now()
       RETURNING id
     )
     UPDATE seat_allocations a SET status = 'CONFIRMED' FROM paid WHERE a.booking_id = paid.id`,
    [id],
  );
  return rowCount === 1;
}

/** The status flip takes the span out of the exclusion constraint, freeing the seat. */
export async function cancelBooking(db: pg.Pool, id: string, userId: string, isAdmin: boolean) {
  const { rowCount } = await db.query(
    `WITH gone AS (
       UPDATE bookings SET status = 'CANCELLED', expires_at = NULL
       WHERE id = $1 AND status IN ('HELD', 'CONFIRMED') AND ($3::boolean OR user_id = $2)
       RETURNING id
     )
     UPDATE seat_allocations a SET status = 'CANCELLED' FROM gone WHERE a.booking_id = gone.id`,
    [id, userId, isAdmin],
  );
  return rowCount === 1;
}
