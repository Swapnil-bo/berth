import { setTimeout as sleep } from 'node:timers/promises';
import type pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../apps/api/src/app.js';
import { burst, makeUsers, type BurstRequest } from './http-burst.js';
import { config, freshDb } from './helpers.js';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** A fresh database with one trip of `seats` seats, and the API listening on a real port. */
async function world(seats: number) {
  const db = await freshDb(seats);
  const app = await buildApp(config);
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  closers.push(async () => {
    app.server.closeAllConnections(); // do not wait for idle keep-alive sockets
    await app.close();
    await db.end();
  });
  return { db, app, url };
}
const count = async (db: pg.Pool, sql: string) => (await db.query(sql)).rows[0].n as number;
const body = (to = 'DD') => ({ tripId: 1, from: 'AA', to });

describe('idempotency under load', () => {
  it('500 requests (50 keys x 10) make exactly 50 bookings', { timeout: 60_000 }, async () => {
    const { db, app, url } = await world(60);
    const users = await makeUsers(db, 50);
    const reqs: BurstRequest[] = [];
    for (let copy = 0; copy < 10; copy++)
      for (const [i, u] of users.entries())
        reqs.push({
          path: '/bookings',
          token: u.token,
          headers: { 'idempotency-key': `burst-key-${i}` },
          body: body(),
        });
    const results = await burst(app, url, reqs);

    expect(results.filter((r) => r.status >= 500)).toHaveLength(0);
    expect(results.filter((r) => r.status === 201)).toHaveLength(50);
    const replays = results.filter((r) => r.status === 200);
    expect(replays).toHaveLength(450);
    expect(replays.every((r) => r.headers['idempotent-replay'] === 'true')).toBe(true);
    // Every copy of a key got the same booking.
    const idsByKey = new Map<string, Set<string>>();
    results.forEach((r, i) => {
      const key = reqs[i]!.headers!['idempotency-key']!;
      idsByKey.set(key, (idsByKey.get(key) ?? new Set()).add(r.json.id));
    });
    expect([...idsByKey.values()].every((ids) => ids.size === 1)).toBe(true);
    expect(await count(db, 'SELECT count(*)::int AS n FROM bookings')).toBe(50);
    expect(await count(db, 'SELECT count(*)::int AS n FROM seat_allocations')).toBe(50);
    expect(await count(db, 'SELECT count(DISTINCT seat_id)::int AS n FROM seat_allocations')).toBe(
      50,
    );
  });

  it('answers 422 when a key is reused for a different request', async () => {
    const { db, app } = await world(3);
    const [user] = await makeUsers(db, 1);
    const post = (to: string) =>
      app.inject({
        method: 'POST',
        url: '/bookings',
        headers: { authorization: `Bearer ${user!.token}`, 'idempotency-key': 'reuse-key-1' },
        payload: body(to),
      });
    expect((await post('DD')).statusCode).toBe(201);
    const second = await post('CC');
    expect(second.statusCode).toBe(422);
    expect(second.json()).toEqual({ error: 'IDEMPOTENCY_KEY_REUSED' });
  });

  it('decides one winner when the same key races with two different requests', async () => {
    const { db, app, url } = await world(3);
    const [user] = await makeUsers(db, 1);
    const reqs = Array.from({ length: 10 }, (_, i) => ({
      path: '/bookings',
      token: user!.token,
      headers: { 'idempotency-key': 'mixed-key-1' },
      body: body(i % 2 === 0 ? 'DD' : 'CC'),
    }));
    const results = await burst(app, url, reqs);

    const created = results.filter((r) => r.status === 201);
    expect(created).toHaveLength(1);
    const winner = created[0]!.json;
    for (const [i, r] of results.entries()) {
      const sameRequest = reqs[i]!.body.to === winner.to;
      if (r.status === 201) continue;
      expect(r.status).toBe(sameRequest ? 200 : 422);
      if (sameRequest) expect(r.json.id).toBe(winner.id);
      else expect(r.json).toEqual({ error: 'IDEMPOTENCY_KEY_REUSED' });
    }
    expect(await count(db, 'SELECT count(*)::int AS n FROM bookings')).toBe(1);
  });

  it('makes one booking when the client aborts mid-request and retries', async () => {
    const { db, app, url } = await world(3);
    const [user] = await makeUsers(db, 1);
    const headers = {
      authorization: `Bearer ${user!.token}`,
      'content-type': 'application/json',
      'idempotency-key': 'abort-key-1',
    };
    const reached = new Promise<void>((resolve) => app.server.once('request', () => resolve()));
    const abort = new AbortController();
    const first = fetch(`${url}/bookings`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body()),
      signal: abort.signal,
    }).catch(() => 'aborted');
    await reached; // the server has the request, then the client gives up
    abort.abort();
    expect(await first).toBe('aborted');

    const retry = await fetch(`${url}/bookings`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body()),
    });
    expect([200, 201]).toContain(retry.status);
    const booking = await retry.json();
    await sleep(300); // let the abandoned request finish on the server
    expect(await count(db, 'SELECT count(*)::int AS n FROM bookings')).toBe(1);
    const stored = await db.query('SELECT id FROM bookings');
    expect(stored.rows[0].id).toBe(booking.id);
  });

  it('lets a failed request be retried with the same key once a seat frees up', async () => {
    const { db, app } = await world(1);
    const [alice, bob] = await makeUsers(db, 2);
    const post = (token: string, key: string) =>
      app.inject({
        method: 'POST',
        url: '/bookings',
        headers: { authorization: `Bearer ${token}`, 'idempotency-key': key },
        payload: body(),
      });
    const held = await post(alice!.token, 'alice-key-1');
    expect(held.statusCode).toBe(201);

    expect((await post(bob!.token, 'bob-retry-key')).statusCode).toBe(409);
    // The failed attempt left no record behind.
    expect(
      await count(db, `SELECT count(*)::int AS n FROM bookings WHERE user_id = '${bob!.id}'`),
    ).toBe(0);

    await app.inject({
      method: 'DELETE',
      url: `/bookings/${held.json().id}`,
      headers: { authorization: `Bearer ${alice!.token}` },
    });
    expect((await post(bob!.token, 'bob-retry-key')).statusCode).toBe(201);
  });

  it('keeps two users with the same key independent', async () => {
    const { db, app } = await world(2);
    const [alice, bob] = await makeUsers(db, 2);
    const post = (token: string) =>
      app.inject({
        method: 'POST',
        url: '/bookings',
        headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'shared-key-1' },
        payload: body(),
      });
    const [a, b] = await Promise.all([post(alice!.token), post(bob!.token)]);
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(a.json().id).not.toBe(b.json().id);
    expect(await count(db, 'SELECT count(*)::int AS n FROM bookings')).toBe(2);
  });
});
