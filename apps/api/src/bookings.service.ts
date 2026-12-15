import { createHash } from 'node:crypto';
import type pg from 'pg';
import type { Booking, CreateBookingBody } from '../../../packages/shared/src/schemas.js';
import { writeAudit } from './audit.js';
import { loadSpan } from './availability.js';
import { expireStaleHolds, insertAllocation, insertHold, lockFreeSeat } from './bookings.repo.js';

const HOLD_SECONDS = 300;
const MAX_ATTEMPTS = 6;

export class BookingError extends Error {
  constructor(
    readonly status: 404 | 409,
    readonly code: 'NO_SUCH_SEGMENT' | 'SOLD_OUT' | 'SEAT_UNAVAILABLE' | 'DUPLICATE_KEY',
  ) {
    super(code);
  }
}

/** Holds one seat. Each attempt is its own transaction. */
export async function createBooking(
  db: pg.Pool,
  userId: string,
  body: CreateBookingBody,
  key: string,
  ttlSeconds = HOLD_SECONDS,
): Promise<Booking> {
  const { tripId, from, to, seatId } = body;
  const soldOut = new BookingError(409, seatId ? 'SEAT_UNAVAILABLE' : 'SOLD_OUT');
  const hash = createHash('sha256')
    .update(JSON.stringify([tripId, from, to, seatId ?? null]))
    .digest('hex');

  const c = await db.connect();
  try {
    const span = await loadSpan(c, tripId, from, to);
    if (!span) throw new BookingError(404, 'NO_SUCH_SEGMENT');

    const exclude: number[] = [];
    let skipLocked = true;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      let seat: number | null = null;
      try {
        await c.query('BEGIN');
        await expireStaleHolds(c, tripId, span);
        // Booking first, so a reused key is reported even when the trip is full.
        const hold = await insertHold(c, { userId, tripId, span, key, hash, ttlSeconds });
        seat = await lockFreeSeat(c, { tripId, span, seatId, exclude, skipLocked });
        if (seat !== null) {
          await insertAllocation(c, { tripId, seatId: seat, span, bookingId: hold.id });
          await writeAudit(c, {
            actor: userId,
            action: 'booking.created',
            entityType: 'booking',
            entityId: hold.id,
            after: { status: 'HELD', tripId, seatId: seat, from, to },
          });
          await c.query('COMMIT');
          const expiresAt = hold.expiresAt.toISOString();
          return { id: hold.id, tripId, seatId: seat, from, to, status: 'HELD', expiresAt };
        }
        await c.query('ROLLBACK');
        if (!skipLocked) throw soldOut;
        // A locked seat may still fit us (A->B next to B->D), so now wait for it.
        skipLocked = false;
      } catch (e) {
        await c.query('ROLLBACK');
        const code = (e as { code?: string }).code;
        if (code === '23505') throw new BookingError(409, 'DUPLICATE_KEY');
        if (code === '23P01' && seat !== null)
          exclude.push(seat); // lost the race for this seat
        else if (code !== '40P01') throw e; // 40P01 = deadlock, safe to retry
      }
    }
    throw soldOut;
  } finally {
    c.release();
  }
}
