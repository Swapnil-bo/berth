import type pg from 'pg';
import type { Booking } from '../../../packages/shared/src/schemas.js';
import type { Effects } from './effects.js';
import { silentNotifier, type Notify } from './notifications.js';
import { SYSTEM, writeAudit, type Actor } from './audit.js';
import type { Span } from './span.js';

/** Flips stale holds overlapping this span, so they stop blocking the constraint. */
export async function expireStaleHolds(
  c: pg.PoolClient,
  tripId: number,
  span: Span,
  actor: Actor = SYSTEM.lazyExpiry,
): Promise<string[]> {
  // Locking in id order stops two expirers from deadlocking each other.
  const { rows } = await c.query(
    `WITH stale AS (
       SELECT id FROM bookings
       WHERE trip_id = $1 AND status = 'HELD' AND expires_at <= now()
         AND int4range(from_seq, to_seq) && $2::int4range
       ORDER BY id FOR UPDATE
     ), flipped AS (
       UPDATE bookings b SET status = 'EXPIRED' FROM stale WHERE b.id = stale.id RETURNING b.id
     ), freed AS (
       UPDATE seat_allocations a SET status = 'EXPIRED' FROM flipped WHERE a.booking_id = flipped.id
     )
     INSERT INTO audit_log (actor, action, entity_type, entity_id, before, after)
     SELECT $3::text, 'booking.expired', 'booking', id::text,
            '{"status":"HELD"}'::jsonb, '{"status":"EXPIRED"}'::jsonb
     FROM flipped
     RETURNING entity_id`,
    [tripId, span.range, actor],
  );
  return rows.map((r) => r.entity_id as string);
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

/** One statement: booking, allocation and audit row change together. False if the hold is gone. */
export async function confirmHold(db: pg.Pool, id: string, actor: Actor = SYSTEM.webhook) {
  const { rowCount } = await db.query(
    `WITH paid AS (
       UPDATE bookings SET status = 'CONFIRMED', expires_at = NULL
       WHERE id = $1 AND status = 'HELD' AND expires_at > now()
       RETURNING id
     ), flipped AS (
       UPDATE seat_allocations a SET status = 'CONFIRMED' FROM paid WHERE a.booking_id = paid.id
     )
     INSERT INTO audit_log (actor, action, entity_type, entity_id, before, after)
     SELECT $2::text, 'booking.confirmed', 'booking', id::text,
            '{"status":"HELD"}'::jsonb, '{"status":"CONFIRMED"}'::jsonb
     FROM paid`,
    [id, actor],
  );
  return rowCount === 1;
}

/** The status flip takes the span out of the exclusion constraint, freeing the seat. */
export async function cancelBooking(
  db: pg.Pool,
  id: string,
  userId: string,
  isAdmin: boolean,
  notify: Notify = silentNotifier,
) {
  const fx = notify.effects();
  const cancelled = await cancelInTransaction(db, id, userId, isAdmin, notify, fx);
  await fx.flush(); // after COMMIT, with the connection already released
  return cancelled;
}

async function cancelInTransaction(
  db: pg.Pool,
  id: string,
  userId: string,
  isAdmin: boolean,
  notify: Notify,
  fx: Effects,
) {
  const c = await db.connect();
  try {
    await c.query('BEGIN');
    // Lock order: the booking row first.
    const { rows } = await c.query<{ status: string }>(
      `SELECT status FROM bookings
       WHERE id = $1 AND status IN ('HELD', 'CONFIRMED') AND ($3::boolean OR user_id = $2)
       FOR UPDATE`,
      [id, userId, isAdmin],
    );
    if (!rows[0]) {
      await c.query('ROLLBACK');
      return false;
    }
    await c.query(`UPDATE bookings SET status = 'CANCELLED', expires_at = NULL WHERE id = $1`, [
      id,
    ]);
    await c.query(`UPDATE seat_allocations SET status = 'CANCELLED' WHERE booking_id = $1`, [id]);
    await writeAudit(c, {
      actor: userId,
      action: 'booking.cancelled',
      entityType: 'booking',
      entityId: id,
      before: { status: rows[0].status },
      after: { status: 'CANCELLED' },
    });
    notify.queue(fx, 'cancelled', id);
    await c.query('COMMIT');
    return true;
  } catch (e) {
    await c.query('ROLLBACK');
    fx.discard();
    throw e;
  } finally {
    c.release();
  }
}

/** The user's existing booking for this idempotency key, if any. */
export async function findByKey(db: Pick<pg.Pool, 'query'>, userId: string, key: string) {
  const { rows } = await db.query<{ id: string; hash: string }>(
    `SELECT id, request_hash AS hash FROM bookings WHERE user_id = $1 AND idempotency_key = $2`,
    [userId, key],
  );
  return rows[0] ?? null;
}

/** A booking as the API shows it, in whatever state it is in now. */
export async function getBookingView(db: Pick<pg.Pool, 'query'>, id: string): Promise<Booking> {
  const { rows } = await db.query(
    `SELECT b.id, b.trip_id AS "tripId", a.seat_id AS "seatId", fs.code AS "from", xs.code AS "to",
            b.status, b.expires_at AS "expiresAt"
     FROM bookings b
     JOIN trip_stops f ON f.trip_id = b.trip_id AND f.seq = b.from_seq
     JOIN stops fs ON fs.id = f.stop_id
     JOIN trip_stops x ON x.trip_id = b.trip_id AND x.seq = b.to_seq
     JOIN stops xs ON xs.id = x.stop_id
     JOIN seat_allocations a ON a.booking_id = b.id
     WHERE b.id = $1`,
    [id],
  );
  const r = rows[0];
  return { ...r, expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null };
}
