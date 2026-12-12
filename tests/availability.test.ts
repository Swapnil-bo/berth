import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../apps/api/src/app.js';
import { config, freshDb, insertBooking } from './helpers.js';

let db: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;

beforeAll(async () => {
  db = await freshDb(2);
  app = await buildApp(config);
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const get = (span: string, token?: string, trip = '1') =>
  app.inject({
    url: `/trips/${trip}/availability?${span}`,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
const statuses = async (span: string, token?: string) =>
  (await get(span, token)).json().map((s: { status: string }) => s.status);

describe('GET /trips/:id/availability', () => {
  it('treats adjacent spans independently', async () => {
    await insertBooking(db, { seat: 1, from: 1, to: 2, status: 'CONFIRMED' });
    expect(await statuses('from=AA&to=DD')).toEqual(['confirmed', 'free']);
    expect(await statuses('from=BB&to=DD')).toEqual(['free', 'free']);
  });

  it('shows your own hold as mine, and as held to everyone else', async () => {
    const payload = { email: 'me@test.dev', password: 'correct-horse-battery' };
    const res = await app.inject({ method: 'POST', url: '/auth/register', payload });
    await insertBooking(db, { seat: 2, from: 2, to: 3, status: 'HELD' });
    await db.query(
      `UPDATE bookings SET user_id = (SELECT id FROM users WHERE email = $1)
       WHERE status = 'HELD'`,
      [payload.email],
    );
    expect(await statuses('from=BB&to=CC', res.json().accessToken)).toEqual(['free', 'mine']);
    expect(await statuses('from=BB&to=CC')).toEqual(['free', 'held']);
  });

  it('rejects bad input', async () => {
    expect((await get('from=DD&to=AA')).statusCode).toBe(404);
    expect((await get('from=AA&to=DD', undefined, '999')).statusCode).toBe(404);
    expect((await get('from=AA&to=DD', undefined, '99999999999')).statusCode).toBe(400);
    expect((await get('from=AA&to=DD', 'garbage')).statusCode).toBe(401);
  });
});
