import { setTimeout as sleep } from 'node:timers/promises';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { confirmHold } from '../apps/api/src/bookings.repo.js';
import { createBooking } from '../apps/api/src/bookings.service.js';
import { freshDb } from './helpers.js';

let db: pg.Pool;
let userId: string;
let n = 0;

beforeAll(async () => {
  db = await freshDb(1);
  const { rows } = await db.query(
    "INSERT INTO users (email, password_hash) VALUES ('g@test.dev', 'x') RETURNING id",
  );
  userId = rows[0].id;
});
beforeEach(() => db.query('TRUNCATE bookings CASCADE'));
afterAll(() => db.end());

const book = (from: string, to: string, ttl?: number) =>
  createBooking(db, userId, { tripId: 1, from, to }, `segment-key-${++n}`, ttl);

describe('segments under concurrency', () => {
  it('lets only one of A->C and B->D have the seat', async () => {
    for (let i = 0; i < 20; i++) {
      await db.query('TRUNCATE bookings CASCADE');
      const results = await Promise.allSettled([book('AA', 'CC'), book('BB', 'DD')]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    }
  });

  it('puts A->B and B->D on the same seat', async () => {
    const [first, second] = await Promise.all([book('AA', 'BB'), book('BB', 'DD')]);
    expect(first.seatId).toBe(second.seatId);
  });

  it('rejects a conflicting row inserted behind the app', async () => {
    const { id } = await book('AA', 'CC');
    const rawInsert = db.query(
      `INSERT INTO seat_allocations (trip_id, seat_id, span, booking_id, status)
       VALUES (1, 1, '[2,4)', $1, 'CONFIRMED')`,
      [id],
    );
    await expect(rawInsert).rejects.toMatchObject({ code: '23P01', constraint: 'no_double_sell' });
  });

  it('never confirms an old hold and also resells its seat', async () => {
    for (let i = 0; i < 30; i++) {
      await db.query('TRUNCATE bookings CASCADE');
      const old = await book('AA', 'DD', 0.03);
      await sleep(i * 2); // sweep across the expiry moment
      const [confirmed, resold] = await Promise.all([
        confirmHold(db, old.id),
        book('AA', 'DD').then(
          () => true,
          () => false,
        ),
      ]);
      expect(confirmed && resold).toBe(false);
    }
  });
});
