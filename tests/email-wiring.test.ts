import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../apps/api/src/app.js';
import { createBooking } from '../apps/api/src/bookings.service.js';
import { createMemorySender, type EmailSender } from '../apps/api/src/email.js';
import { Notifier } from '../apps/api/src/notifications.js';
import { config, freshDb } from './helpers.js';

let db: pg.Pool;
let n = 0;

beforeAll(async () => {
  db = await freshDb(1);
});
beforeEach(() => db.query('TRUNCATE bookings CASCADE'));
afterAll(() => db.end());

async function setup(sender: EmailSender) {
  const app = await buildApp(config, {}, sender);
  const email = `w${++n}@test.dev`;
  const payload = { email, password: 'correct-horse-battery' };
  const token = (await app.inject({ method: 'POST', url: '/auth/register', payload })).json()
    .accessToken;
  const headers = { authorization: `Bearer ${token}` };
  const book = () =>
    app.inject({
      method: 'POST',
      url: '/bookings',
      headers: { ...headers, 'idempotency-key': `wiring-key-${++n}` },
      payload: { tripId: 1, from: 'AA', to: 'DD' },
    });
  return { app, email, headers, book };
}

describe('emails through the API', () => {
  it('sends hold, confirmed and cancelled emails, in order, to the user', async () => {
    const sender = createMemorySender();
    const { app, email, headers, book } = await setup(sender);
    const { id } = (await book()).json();
    await app.inject({ method: 'POST', url: `/bookings/${id}/confirm`, headers });
    await app.payments.settled();
    await app.inject({ method: 'DELETE', url: `/bookings/${id}`, headers });
    expect(sender.sent.map((m) => m.subject)).toEqual([
      'Seat held: A to D',
      'Booking confirmed: A to D',
      'Booking cancelled: A to D',
    ]);
    expect(new Set(sender.sent.map((m) => m.to))).toEqual(new Set([email]));
    await app.close();
  });

  it('sends nothing for a booking that failed', async () => {
    const sender = createMemorySender();
    const first = await setup(sender);
    await first.book();
    const second = await setup(sender);
    expect((await second.book()).statusCode).toBe(409);
    expect(sender.sent).toHaveLength(1);
    await first.app.close();
    await second.app.close();
  });

  it('emails the owner of a hold that expired and was reclaimed', async () => {
    const sender = createMemorySender();
    const notifier = new Notifier(db, sender, { error: () => {} });
    const users = await db.query(
      `INSERT INTO users (email, password_hash) VALUES ('old@test.dev','x'), ('new@test.dev','x')
       RETURNING id, email`,
    );
    const [oldUser, newUser] = users.rows;
    const body = { tripId: 1, from: 'AA', to: 'DD' };
    await createBooking(db, oldUser.id, body, 'old-wiring-key', -1, notifier);
    await createBooking(db, newUser.id, body, 'new-wiring-key', undefined, notifier);
    expect(sender.sent.map((m) => [m.to, m.subject])).toEqual([
      ['old@test.dev', 'Seat held: A to D'],
      ['old@test.dev', 'Hold expired: A to D'],
      ['new@test.dev', 'Seat held: A to D'],
    ]);
  });

  it('never fails or rolls back a booking when the email sender is down', async () => {
    const broken: EmailSender = {
      send: async () => {
        throw new Error('smtp is down');
      },
    };
    const { app, headers, book } = await setup(broken);
    const res = await book();
    expect(res.statusCode).toBe(201);
    const { id } = res.json();
    await app.inject({ method: 'POST', url: `/bookings/${id}/confirm`, headers });
    await app.payments.settled();
    const cancelled = await app.inject({ method: 'DELETE', url: `/bookings/${id}`, headers });
    expect(cancelled.statusCode).toBe(204);
    const { rows } = await db.query(
      'SELECT b.status, count(a.*)::int AS audits FROM bookings b JOIN audit_log a ON a.entity_id = b.id::text WHERE b.id = $1 GROUP BY b.status',
      [id],
    );
    expect(rows[0]).toEqual({ status: 'CANCELLED', audits: 3 });
    await app.close();
  });
});
