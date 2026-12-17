import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../apps/api/src/app.js';
import { config, freshDb } from './helpers.js';

let db: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let token: string;

beforeAll(async () => {
  db = await freshDb(1);
  app = await buildApp(config);
  const payload = { email: 'r@test.dev', password: 'correct-horse-battery' };
  const res = await app.inject({ method: 'POST', url: '/auth/register', payload });
  token = res.json().accessToken;
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const post = (key?: string, auth = true, tripId = 1) =>
  app.inject({
    method: 'POST',
    url: '/bookings',
    headers: {
      ...(auth && { authorization: `Bearer ${token}` }),
      ...(key && { 'idempotency-key': key }),
    },
    payload: { tripId, from: 'AA', to: 'DD' },
  });

describe('POST /bookings', () => {
  it('requires a login and an Idempotency-Key', async () => {
    expect((await post('route-key-1', false)).statusCode).toBe(401);
    expect((await post()).statusCode).toBe(400);
  });

  it('holds a seat, then reports duplicate key and sold out', async () => {
    const first = await post('route-key-1');
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({ status: 'HELD', seatId: 1 });
    const replay = await post('route-key-1');
    expect(replay.statusCode).toBe(200);
    expect(replay.headers['idempotent-replay']).toBe('true');
    expect(replay.json()).toEqual(first.json());
    expect((await post('route-key-2')).json()).toEqual({ error: 'SOLD_OUT' });
    expect((await post('route-key-3', true, 999)).statusCode).toBe(404);
  });
});
