import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../apps/api/src/app.js';
import { createBooking } from '../apps/api/src/bookings.service.js';
import { config, freshDb } from './helpers.js';

let db: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let token: string;
let userId: string;

beforeAll(async () => {
  db = await freshDb(1);
  app = await buildApp(config);
  const payload = { email: 'l@test.dev', password: 'correct-horse-battery' };
  token = (await app.inject({ method: 'POST', url: '/auth/register', payload })).json().accessToken;
  userId = (await db.query('SELECT id FROM users')).rows[0].id;
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const trail = async (id: string) =>
  (
    await db.query(
      `SELECT actor, action, entity_type, before, after FROM audit_log
       WHERE entity_id = $1 ORDER BY id`,
      [id],
    )
  ).rows;

describe('audit trail', () => {
  it('records create, confirm and cancel with actor, before and after', async () => {
    const headers = { authorization: `Bearer ${token}` };
    const booked = await app.inject({
      method: 'POST',
      url: '/bookings',
      headers: { ...headers, 'idempotency-key': 'lifecycle-key-1' },
      payload: { tripId: 1, from: 'AA', to: 'DD' },
    });
    const { id } = booked.json();
    await app.inject({ method: 'POST', url: `/bookings/${id}/confirm`, headers });
    await app.payments.settled();
    await app.inject({ method: 'DELETE', url: `/bookings/${id}`, headers });

    expect(await trail(id)).toEqual([
      {
        actor: userId,
        action: 'booking.created',
        entity_type: 'booking',
        before: null,
        after: { status: 'HELD', tripId: 1, seatId: 1, from: 'AA', to: 'DD' },
      },
      {
        actor: 'system:webhook',
        action: 'booking.confirmed',
        entity_type: 'booking',
        before: { status: 'HELD' },
        after: { status: 'CONFIRMED' },
      },
      {
        actor: userId,
        action: 'booking.cancelled',
        entity_type: 'booking',
        before: { status: 'CONFIRMED' },
        after: { status: 'CANCELLED' },
      },
    ]);
  });

  it('records one expiry when a stale hold is reclaimed', async () => {
    const old = await createBooking(
      db,
      userId,
      { tripId: 1, from: 'AA', to: 'DD' },
      'old-key-1',
      -1,
    );
    await createBooking(db, userId, { tripId: 1, from: 'AA', to: 'DD' }, 'new-key-1');
    const rows = await trail(old.id);
    expect(rows.map((r) => r.action)).toEqual(['booking.created', 'booking.expired']);
    expect(rows[1]).toMatchObject({
      actor: 'system:lazy-expiry',
      before: { status: 'HELD' },
      after: { status: 'EXPIRED' },
    });
  });
});
