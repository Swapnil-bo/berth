import type pg from 'pg';
import type { TripSummary } from '../../../packages/shared/src/schemas.js';

const SEARCH = `
  SELECT t.id,
         t.service_date::text AS "serviceDate",
         t.departs_at AS "departsAt",
         jsonb_build_object(
           'GENERAL', count(*) FILTER (WHERE ts.quota = 'GENERAL' AND busy.seat_id IS NULL),
           'LADIES',  count(*) FILTER (WHERE ts.quota = 'LADIES'  AND busy.seat_id IS NULL),
           'SENIOR',  count(*) FILTER (WHERE ts.quota = 'SENIOR'  AND busy.seat_id IS NULL)
         ) AS available
  FROM trips t
  JOIN trip_stops f ON f.trip_id = t.id
  JOIN stops fs ON fs.id = f.stop_id AND fs.code = $1
  JOIN trip_stops x ON x.trip_id = t.id AND x.seq > f.seq
  JOIN stops xs ON xs.id = x.stop_id AND xs.code = $2
  JOIN trip_seats ts ON ts.trip_id = t.id
  LEFT JOIN LATERAL (
    SELECT a.seat_id
    FROM seat_allocations a
    JOIN bookings b ON b.id = a.booking_id
    WHERE a.trip_id = t.id AND a.seat_id = ts.seat_id
      AND a.status IN ('HELD', 'CONFIRMED') -- lets the partial GiST index be used
      AND a.span && int4range(f.seq, x.seq)
      AND (a.status = 'CONFIRMED' OR b.expires_at > now()) -- expired holds are free
    LIMIT 1
  ) busy ON true
  WHERE t.service_date = $3::date
  GROUP BY t.id
  ORDER BY t.departs_at`;

export async function searchTrips(
  db: pg.Pool,
  q: { from: string; to: string; date: string },
): Promise<TripSummary[]> {
  const { rows } = await db.query(SEARCH, [q.from, q.to, q.date]);
  return rows.map((r) => ({ ...r, departsAt: r.departsAt.toISOString() }));
}
