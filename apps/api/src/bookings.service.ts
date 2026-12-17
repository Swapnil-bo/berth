import { createHash } from 'node:crypto';
import type pg from 'pg';
import type { Booking, CreateBookingBody } from '../../../packages/shared/src/schemas.js';
import { writeAudit } from './audit.js';
import { loadSpan } from './availability.js';
import {
  expireStaleHolds,
  findByKey,
  getBookingView,
  insertAllocation,
  insertHold,
  lockFreeSeat,
} from './bookings.repo.js';
import type { Effects } from './effects.js';
import { silentNotifier, type Notify } from './notifications.js';
import type { Span } from './span.js';

const HOLD_SECONDS = 300;
const MAX_ATTEMPTS = 6;
const KEY_CONSTRAINT = 'bookings_user_id_idempotency_key_key';

/** replayed is set when an earlier request with the same key already made this booking. */
export type BookingResult = Booking & { replayed?: true };

/** Same key and same request: the original booking, as it is now. Different request: 422. */
async function replay(
  db: Pick<pg.Pool, 'query'>,
  existing: { id: string; hash: string },
  hash: string,
): Promise<BookingResult> {
  if (existing.hash !== hash) throw new BookingError(422, 'IDEMPOTENCY_KEY_REUSED');
  return { ...(await getBookingView(db, existing.id)), replayed: true };
}

export class BookingError extends Error {
  constructor(
    readonly status: 404 | 409 | 422,
    readonly code: 'NO_SUCH_SEGMENT' | 'SOLD_OUT' | 'SEAT_UNAVAILABLE' | 'IDEMPOTENCY_KEY_REUSED',
  ) {
    super(code);
  }
}

export type PlaceInput = {
  userId: string;
  tripId: number;
  span: Span;
  from: string;
  to: string;
  seatId?: number;
  key: string;
  hash: string;
  ttlSeconds: number;
};
export type PlaceContext = { notify: Notify; fx: Effects; skipLocked: boolean; exclude: number[] };
export type Placement =
  { kind: 'placed'; booking: Booking } | { kind: 'no-seat' } | { kind: 'conflict'; seatId: number };

/**
 * One placement attempt inside a transaction the CALLER owns (it does BEGIN and COMMIT).
 * It runs in a SAVEPOINT, so losing a race (23P01) or finding no seat undoes only this
 * attempt, never the caller's earlier work, and the transaction stays usable.
 * Any other error (duplicate key, deadlock) undoes the attempt and is rethrown.
 */
export async function placeBooking(
  c: pg.PoolClient,
  input: PlaceInput,
  ctx: PlaceContext,
): Promise<Placement> {
  const { userId, tripId, span, from, to, seatId, key, hash, ttlSeconds } = input;
  const { notify, fx } = ctx;
  const mark = fx.mark();
  const undo = async () => {
    await c.query('ROLLBACK TO SAVEPOINT place');
    await c.query('RELEASE SAVEPOINT place');
    fx.rollbackTo(mark);
  };
  let seat: number | null = null;
  await c.query('SAVEPOINT place');
  try {
    for (const id of await expireStaleHolds(c, tripId, span)) notify.queue(fx, 'expired', id);
    // Booking first, so a reused key is reported even when the trip is full.
    const hold = await insertHold(c, { userId, tripId, span, key, hash, ttlSeconds });
    seat = await lockFreeSeat(c, {
      tripId,
      span,
      seatId,
      exclude: ctx.exclude,
      skipLocked: ctx.skipLocked,
    });
    if (seat !== null) {
      await insertAllocation(c, { tripId, seatId: seat, span, bookingId: hold.id });
      await writeAudit(c, {
        actor: userId,
        action: 'booking.created',
        entityType: 'booking',
        entityId: hold.id,
        after: { status: 'HELD', tripId, seatId: seat, from, to },
      });
      notify.queue(fx, 'hold_created', hold.id);
      await c.query('RELEASE SAVEPOINT place');
      const expiresAt = hold.expiresAt.toISOString();
      const booking: Booking = {
        id: hold.id,
        tripId,
        seatId: seat,
        from,
        to,
        status: 'HELD',
        expiresAt,
      };
      return { kind: 'placed', booking };
    }
  } catch (e) {
    await undo();
    if ((e as { code?: string }).code === '23P01' && seat !== null) {
      return { kind: 'conflict', seatId: seat }; // lost the race for this seat
    }
    throw e;
  }
  await undo();
  return { kind: 'no-seat' };
}

/** Holds one seat, then sends the hold email once the booking is committed. */
export async function createBooking(
  db: pg.Pool,
  userId: string,
  body: CreateBookingBody,
  key: string,
  ttlSeconds = HOLD_SECONDS,
  notify: Notify = silentNotifier,
): Promise<BookingResult> {
  const fx = notify.effects();
  const booking = await placeWithRetry(db, userId, body, key, ttlSeconds, notify, fx);
  await fx.flush(); // after COMMIT, with the connection already released
  return booking;
}

/** Owns the transaction and the retry loop. Each attempt is its own transaction. */
async function placeWithRetry(
  db: pg.Pool,
  userId: string,
  body: CreateBookingBody,
  key: string,
  ttlSeconds: number,
  notify: Notify,
  fx: Effects,
): Promise<BookingResult> {
  const { tripId, from, to, seatId } = body;
  const soldOut = new BookingError(409, seatId ? 'SEAT_UNAVAILABLE' : 'SOLD_OUT');
  const hash = createHash('sha256')
    .update(JSON.stringify([tripId, from, to, seatId ?? null]))
    .digest('hex');

  // Fast path: a retry of a finished request needs no connection held and no locks.
  const existing = await findByKey(db, userId, key);
  if (existing) return replay(db, existing, hash);

  const c = await db.connect();
  try {
    const span = await loadSpan(c, tripId, from, to);
    if (!span) throw new BookingError(404, 'NO_SUCH_SEGMENT');

    const input: PlaceInput = { userId, tripId, span, from, to, seatId, key, hash, ttlSeconds };
    const ctx: PlaceContext = { notify, fx, skipLocked: true, exclude: [] };
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      try {
        await c.query('BEGIN');
        const placed = await placeBooking(c, input, ctx);
        if (placed.kind === 'placed') {
          await c.query('COMMIT');
          return placed.booking;
        }
        await c.query('ROLLBACK');
        if (placed.kind === 'conflict') ctx.exclude.push(placed.seatId);
        else if (!ctx.skipLocked) throw soldOut;
        // A locked seat may still fit us (A->B next to B->D), so now wait for it.
        else ctx.skipLocked = false;
      } catch (e) {
        await c.query('ROLLBACK');
        fx.discard();
        const { code, constraint } = e as { code?: string; constraint?: string };
        if (code === '23505' && constraint === KEY_CONSTRAINT) {
          // A concurrent request with this key committed first. Its result is the answer.
          const winner = await findByKey(c, userId, key);
          if (winner) return replay(c, winner, hash);
        }
        if (code !== '40P01') throw e; // 40P01 = deadlock, safe to retry
      }
    }
    throw soldOut;
  } finally {
    c.release();
  }
}
