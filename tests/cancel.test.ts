import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../apps/api/src/app.js';
import { config, freshDb } from './helpers.js';

let db: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let owner: string;
let other: string;
let admin: string;
let n = 0;

const password = 'correct-horse-battery';
const auth = (email: string, path: 'register' | 'login' = 'register') =>
  app
    .inject({ method: 'POST', url: `/auth/${path}`, payload: { email, password } })
    .then((r) => r.json().accessToken as string);

beforeAll(async () => {
  db = await freshDb(1);
  app = await buildApp(config);
  owner = await auth('owner@test.dev');
  other = await auth('other@test.dev');
  await auth('admin@test.dev');
  await db.query("UPDATE users SET role = 'admin' WHERE email = 'admin@test.dev'");
  admin = await auth('admin@test.dev', 'login');
});
beforeEach(() => db.query('TRUNCATE bookings CASCADE'));
afterAll(async () => {
  await app.close();
  await db.end();
});

const book = () =>
  app.inject({
    method: 'POST',
    url: '/bookings',
    headers: { authorization: `Bearer ${owner}`, 'idempotency-key': `cancel-key-${++n}` },
    payload: { tripId: 1, from: 'AA', to: 'DD' },
  });
const cancel = async (id: string, token: string) =>
  (
    await app.inject({
      method: 'DELETE',
      url: `/bookings/${id}`,
      headers: { authorization: `Bearer ${token}` },
    })
  ).statusCode;

describe('DELETE /bookings/:id', () => {
  it('lets the owner cancel, which frees the seat', async () => {
    const { id } = (await book()).json();
    expect(await cancel(id, owner)).toBe(204);
    expect(await cancel(id, owner)).toBe(204);
    expect((await book()).statusCode).toBe(201);
  });

  it('hides the booking from other users', async () => {
    const { id } = (await book()).json();
    expect(await cancel(id, other)).toBe(404);
    expect((await book()).statusCode).toBe(409);
  });

  it('lets an admin cancel a confirmed booking', async () => {
    const { id } = (await book()).json();
    await db.query("UPDATE bookings SET status = 'CONFIRMED', expires_at = NULL");
    await db.query("UPDATE seat_allocations SET status = 'CONFIRMED'");
    expect(await cancel(id, admin)).toBe(204);
    expect((await book()).statusCode).toBe(201);
  });

  it('refuses to cancel an expired booking', async () => {
    const { id } = (await book()).json();
    await db.query("UPDATE bookings SET status = 'EXPIRED'");
    expect(await cancel(id, owner)).toBe(409);
  });
});
