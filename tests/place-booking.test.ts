import { setTimeout as sleep } from 'node:timers/promises';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  placeBooking,
  type PlaceContext,
  type PlaceInput,
} from '../apps/api/src/bookings.service.js';
import { Effects } from '../apps/api/src/effects.js';
import type { EmailKind, Notify } from '../apps/api/src/notifications.js';
import { freshDb } from './helpers.js';

let db: pg.Pool;
let users: string[];
const queued: Array<[EmailKind, string]> = [];

// Records which emails were queued, and sends them only on flush.
const notify: Notify = {
  effects: () => new Effects({ error: () => {} }),
  queue: (fx, kind, id) => fx.add(async () => void queued.push([kind, id])),
};

beforeAll(async () => {
  db = await freshDb(1); // one seat
  const { rows } = await db.query(
    `INSERT INTO users (email, password_hash) VALUES ('p1@test.dev','x'), ('p2@test.dev','x')
     RETURNING id`,
  );
  users = rows.map((r) => r.id);
});
beforeEach(async () => {
  await db.query('TRUNCATE bookings CASCADE');
  queued.length = 0;
});
afterAll(() => db.end());

const input = (user: number, key: string): PlaceInput => ({
  userId: users[user]!,
  tripId: 1,
  span: { fromSeq: 1, toSeq: 4, range: '[1,4)' },
  from: 'AA',
  to: 'DD',
  key,
  hash: 'h',
  ttlSeconds: 300,
});
const context = (fx: Effects): PlaceContext => ({ notify, fx, skipLocked: true, exclude: [] });
const count = async (table: string) =>
  (await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;

describe('placeBooking inside a transaction the caller owns', () => {
  it('keeps the first placement when the second finds no seat', async () => {
    const c = await db.connect();
    const fx = notify.effects();
    await c.query('BEGIN');
    const first = await placeBooking(c, input(0, 'pk-1'), context(fx));
    const second = await placeBooking(c, input(1, 'pk-2'), context(fx));
    await c.query('COMMIT');
    c.release();
    await fx.flush();

    expect(first.kind).toBe('placed');
    expect(second.kind).toBe('no-seat');
    expect(await count('bookings')).toBe(1); // the second hold row was undone
    expect(await count('seat_allocations')).toBe(1);
    // Only the surviving placement's email was queued.
    expect(queued).toEqual([['hold_created', first.kind === 'placed' ? first.booking.id : '']]);
  });

  it('survives losing a race: the transaction stays usable', async () => {
    // Another transaction holds the same seat but has not committed yet.
    const other = await db.connect();
    await other.query('BEGIN');
    const { rows } = await other.query(
      `INSERT INTO bookings (user_id, trip_id, from_seq, to_seq, idempotency_key, request_hash, expires_at)
       VALUES ($1, 1, 1, 4, 'other-key', 'h', now() + interval '5 minutes') RETURNING id`,
      [users[0]],
    );
    await other.query(
      `INSERT INTO seat_allocations (trip_id, seat_id, span, booking_id, status)
       VALUES (1, 1, '[1,4)', $1, 'HELD')`,
      [rows[0].id],
    );

    const c = await db.connect();
    const fx = notify.effects();
    await c.query('BEGIN');
    const pending = placeBooking(c, input(1, 'pk-3'), context(fx)); // blocks on the constraint
    await sleep(200);
    await other.query('COMMIT');
    other.release();
    const result = await pending;

    expect(result).toEqual({ kind: 'conflict', seatId: 1 });
    // The failed attempt did not poison the transaction, and its hold row is gone.
    const inside = await c.query('SELECT count(*)::int AS n FROM bookings');
    expect(inside.rows[0].n).toBe(1);
    await c.query('COMMIT');
    c.release();
    await fx.flush();
    expect(queued).toEqual([]);
  });
});
