import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createBooking } from '../apps/api/src/bookings.service.js';
import { freshDb } from './helpers.js';

let db: pg.Pool;
let userId: string;
let n = 0;

beforeAll(async () => {
  db = await freshDb(1); // one seat, so every conflict is visible
  const { rows } = await db.query(
    "INSERT INTO users (email, password_hash) VALUES ('s@test.dev', 'x') RETURNING id",
  );
  userId = rows[0].id;
});
beforeEach(() => db.query('TRUNCATE bookings CASCADE'));
afterAll(() => db.end());

const book = (from: string, to: string, key = `key-${++n}-test`, ttl?: number) =>
  createBooking(db, userId, { tripId: 1, from, to }, key, ttl);

describe('createBooking', () => {
  it('sells adjacent spans on one seat and refuses overlaps', async () => {
    await book('AA', 'BB');
    await book('BB', 'DD');
    await expect(book('AA', 'CC')).rejects.toMatchObject({ code: 'SOLD_OUT' });
  });

  it('never reports a false sold-out for concurrent adjacent spans', async () => {
    for (let i = 0; i < 20; i++) {
      await db.query('TRUNCATE bookings CASCADE');
      await Promise.all([book('AA', 'BB'), book('BB', 'DD')]);
    }
  });

  it('lets exactly one of 10 concurrent buyers win', async () => {
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => book('AA', 'DD')));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results)
      if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'SOLD_OUT' });
  });

  it('reclaims an expired hold', async () => {
    const old = await book('AA', 'DD', 'expired-key', -1);
    await book('AA', 'DD');
    const { rows } = await db.query('SELECT status FROM bookings WHERE id = $1', [old.id]);
    expect(rows[0].status).toBe('EXPIRED');
  });

  it('replays the original booking for a reused idempotency key', async () => {
    const first = await book('AA', 'DD', 'same-key-1');
    const again = await book('AA', 'DD', 'same-key-1');
    expect(again).toMatchObject({ id: first.id, seatId: first.seatId, replayed: true });
    expect(first).not.toHaveProperty('replayed');
    const { rows } = await db.query('SELECT count(*)::int AS n FROM bookings');
    expect(rows[0].n).toBe(1);
  });

  it('rejects a reused key with a different request', async () => {
    await book('AA', 'CC', 'same-key-2');
    await expect(book('AA', 'DD', 'same-key-2')).rejects.toMatchObject({
      status: 422,
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
  });
});
