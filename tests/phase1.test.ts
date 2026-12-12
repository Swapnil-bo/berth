import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../apps/api/src/app.js';
import { migrate } from '../scripts/migrate.js';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://berth:berth@localhost:5432/berth_test';
const config = {
  DATABASE_URL: url,
  REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
  JWT_SECRET: 'test-secret-test-secret-test-secret',
  PORT: 0,
  NODE_ENV: 'test' as const,
};
const db = new pg.Pool({ connectionString: url });
let app: Awaited<ReturnType<typeof buildApp>>;

beforeAll(async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(url);
  app = await buildApp(config);
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const creds = { email: 'a@example.com', password: 'correct-horse-battery' };
const post = (path: string, token?: string, payload?: object) =>
  app.inject({
    method: 'POST',
    url: path,
    payload,
    cookies: token ? { refresh_token: token } : {},
  });
const cookieOf = (r: Awaited<ReturnType<typeof post>>) => r.cookies[0]!.value;

describe('auth', () => {
  it('registers, logs in, rejects bad passwords and duplicates', async () => {
    expect((await post('/auth/register', undefined, creds)).statusCode).toBe(201);
    expect((await post('/auth/register', undefined, creds)).statusCode).toBe(409);
    expect((await post('/auth/login', undefined, creds)).statusCode).toBe(200);
    const bad = { ...creds, password: 'wrong-password-here' };
    expect((await post('/auth/login', undefined, bad)).statusCode).toBe(401);
  });

  it('rotates, and reuse of an old token kills the family', async () => {
    const first = cookieOf(await post('/auth/login', undefined, creds));
    const second = cookieOf(await post('/auth/refresh', first));
    expect(second).not.toBe(first);
    expect((await post('/auth/refresh', first)).statusCode).toBe(401);
    expect((await post('/auth/refresh', second)).statusCode).toBe(401);
  });

  it('logout revokes the session', async () => {
    const token = cookieOf(await post('/auth/login', undefined, creds));
    expect((await post('/auth/logout', token)).statusCode).toBe(204);
    expect((await post('/auth/refresh', token)).statusCode).toBe(401);
  });

  it('enforces roles', async () => {
    const call = async () => {
      const { accessToken } = (await post('/auth/login', undefined, creds)).json();
      const headers = { authorization: `Bearer ${accessToken}` };
      return (await app.inject({ url: '/admin/ping', headers })).statusCode;
    };
    expect((await app.inject({ url: '/admin/ping' })).statusCode).toBe(401);
    expect(await call()).toBe(403);
    await db.query("UPDATE users SET role = 'admin'");
    expect(await call()).toBe(200);
  });

  it('healthz reports both dependencies', async () => {
    expect((await app.inject({ url: '/healthz' })).json()).toEqual({ postgres: 'ok', redis: 'ok' });
  });
});

describe('schema', () => {
  it('blocks overlapping spans across two connections, allows adjacent ones', async () => {
    await db.query(`
      INSERT INTO routes (name) VALUES ('r');
      INSERT INTO stops (code, name) VALUES ('A','A'),('B','B'),('C','C'),('D','D');
      INSERT INTO vehicles (code) VALUES ('v');
      INSERT INTO seats (vehicle_id, seat_no, quota) VALUES (1,1,'GENERAL');
      INSERT INTO trips (route_id, vehicle_id, service_date, departs_at) VALUES (1,1,'2027-01-01',now());
      INSERT INTO trip_stops SELECT 1, id, id FROM stops;
      INSERT INTO trip_seats VALUES (1,1,'GENERAL');`);
    const { rows } = await db.query(
      `INSERT INTO bookings (user_id, trip_id, from_seq, to_seq, status, idempotency_key, request_hash)
       SELECT id, 1, 1, 4, 'CONFIRMED', 'k', 'h' FROM users RETURNING id`,
    );
    const insert = (c: pg.PoolClient, span: string) =>
      c.query(
        "INSERT INTO seat_allocations (trip_id, seat_id, span, booking_id, status) VALUES (1,1,$1,$2,'CONFIRMED')",
        [span, rows[0].id],
      );
    const [a, b] = [await db.connect(), await db.connect()];
    await a.query('BEGIN');
    await insert(a, '[1,3)');
    // b must wait on a's uncommitted row, then fail once a commits.
    const rival = insert(b, '[2,4)').then(
      () => 'inserted',
      (e) => e.code as string,
    );
    await new Promise((r) => setTimeout(r, 100));
    await a.query('COMMIT');
    expect(await rival).toBe('23P01');
    await insert(b, '[3,4)');
    await expect(insert(b, '[2,2)')).rejects.toMatchObject({ code: '23514' });
    a.release();
    b.release();
  });

  it('migrates up, down, up from empty', async () => {
    const count = async () =>
      Number(
        (await db.query("SELECT count(*) FROM pg_tables WHERE schemaname='public'")).rows[0].count,
      );
    await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await migrate(url);
    const full = await count();
    await migrate(url, 'down');
    expect(await count()).toBe(1);
    await migrate(url);
    expect(await count()).toBe(full);
  });
});
