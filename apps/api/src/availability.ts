import type pg from 'pg';
import type { SeatAvailability } from '../../../packages/shared/src/schemas.js';
import { spanFor, type TripStop } from './span.js';

/** Null if the trip does not exist or does not travel from -> to. */
export async function loadSpan(
  db: pg.Pool | pg.PoolClient,
  tripId: number,
  from: string,
  to: string,
) {
  const { rows } = await db.query<TripStop>(
    `SELECT s.code, ts.seq FROM trip_stops ts JOIN stops s ON s.id = ts.stop_id
     WHERE ts.trip_id = $1`,
    [tripId],
  );
  return spanFor(rows, from, to);
}

// A seat can have several bookings inside one span: anyone else's wins over 'mine'.
const AVAILABILITY = `
  SELECT ts.seat_id AS "seatId", s.seat_no AS "seatNo", ts.quota,
         CASE
           WHEN bool_or(a.status = 'CONFIRMED' AND b.user_id IS DISTINCT FROM $3) THEN 'confirmed'
           WHEN bool_or(a.status = 'HELD' AND b.user_id IS DISTINCT FROM $3) THEN 'held'
           WHEN bool_or(a.id IS NOT NULL) THEN 'mine'
           ELSE 'free'
         END AS status
  FROM trip_seats ts
  JOIN seats s ON s.id = ts.seat_id
  LEFT JOIN (
    seat_allocations a
    JOIN bookings b ON b.id = a.booking_id
      AND (a.status = 'CONFIRMED' OR b.expires_at > now()) -- expired holds are free
  ) ON a.trip_id = ts.trip_id AND a.seat_id = ts.seat_id
    AND a.status IN ('HELD', 'CONFIRMED')
    AND a.span && $2::int4range
  WHERE ts.trip_id = $1
  GROUP BY ts.seat_id, s.seat_no, ts.quota
  ORDER BY s.seat_no`;

export async function getAvailability(
  db: pg.Pool,
  tripId: number,
  q: { from: string; to: string },
  userId: string | null,
): Promise<SeatAvailability[] | null> {
  const span = await loadSpan(db, tripId, q.from, q.to);
  if (!span) return null;
  const { rows } = await db.query<SeatAvailability>(AVAILABILITY, [tripId, span.range, userId]);
  return rows;
}
