import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../apps/api/src/app.js';
import { createBooking } from '../apps/api/src/bookings.service.js';
import type { PaymentOptions } from '../apps/api/src/payments.routes.js';
import { config, freshDb } from './helpers.js';

let db: pg.Pool;
let token: string;
let userId: string;
let n = 0;

beforeAll(async () => {
  db = await freshDb(1);
  const app = await buildApp(config);
  const payload = { email: 'c@test.dev', password: 'correct-horse-battery' };
  token = (await app.inject({ method: 'POST', url: '/auth/register', payload })).json().accessToken;
  userId = (await db.query('SELECT id FROM users')).rows[0].id;
  await app.close();
});
beforeEach(() => db.query('TRUNCATE bookings CASCADE'));
afterAll(() => db.end());

const hold = (ttl?: number) =>
  createBooking(db, userId, { tripId: 1, from: 'AA', to: 'DD' }, `confirm-key-${++n}`, ttl);
const statuses = async () =>
  (
    await db.query(
      `SELECT b.status AS booking, a.status AS seat
       FROM bookings b JOIN seat_allocations a ON a.booking_id = b.id`,
    )
  ).rows[0];

/** Confirms, waits for the webhook, and returns the HTTP status of the confirm call. */
async function confirm(id: string, payment: PaymentOptions = {}, auth = token) {
  const app = await buildApp(config, payment);
  const res = await app.inject({
    method: 'POST',
    url: `/bookings/${id}/confirm`,
    headers: { authorization: `Bearer ${auth}` },
  });
  await app.payments.settled();
  await app.close();
  return res.statusCode;
}

describe('confirm', () => {
  it('confirms once even when the webhook arrives twice', async () => {
    const { id } = await hold();
    expect(await confirm(id, { deliveries: 2 })).toBe(202);
    expect(await statuses()).toEqual({ booking: 'CONFIRMED', seat: 'CONFIRMED' });
    expect(await confirm(id)).toBe(200);
  });

  it('keeps the hold when payment fails', async () => {
    const { id } = await hold();
    await confirm(id, { fail: true });
    expect(await statuses()).toEqual({ booking: 'HELD', seat: 'HELD' });
  });

  it('refuses an expired hold', async () => {
    const { id } = await hold(-1);
    expect(await confirm(id)).toBe(409);
  });

  it('does not confirm if the hold expires while payment is in flight', async () => {
    const { id } = await hold(1);
    expect(await confirm(id, { delayMs: 1200 })).toBe(202);
    expect(await statuses()).toEqual({ booking: 'HELD', seat: 'HELD' });
  });

  it('rejects an unsigned webhook and unknown bookings', async () => {
    const app = await buildApp(config);
    const res = await app.inject({ method: 'POST', url: '/webhooks/payment', payload: {} });
    expect(res.statusCode).toBe(401);
    await app.close();
    expect(await confirm('00000000-0000-4000-8000-000000000000')).toBe(404);
  });
});
