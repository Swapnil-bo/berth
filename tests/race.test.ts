import { Agent, request } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { SignJWT } from 'jose';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../apps/api/src/app.js';
import { config, freshDb } from './helpers.js';

const CLIENTS = 200; // far more than the pool of 20, so queueing is expected
const BATCH = 50; // macOS queues only about 128 not-yet-accepted connections
const agent = new Agent({ keepAlive: true });

let db: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let url: string;
let tokens: string[];
let accepted = 0; // connections the server has actually taken off the queue

beforeAll(async () => {
  db = await freshDb(1);
  app = await buildApp(config);
  app.server.on('connection', () => accepted++);
  url = await app.listen({ port: 0, host: '127.0.0.1' });
  // Insert users and sign tokens directly: 200 password hashes would only slow the test.
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO users (email, password_hash)
     SELECT 'u' || n || '@test.dev', 'x' FROM generate_series(1, $1::int) n RETURNING id`,
    [CLIENTS],
  );
  const secret = new TextEncoder().encode(config.JWT_SECRET);
  tokens = await Promise.all(
    rows.map((u) =>
      new SignJWT({ role: 'passenger' })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(u.id)
        .setExpirationTime('5m')
        .sign(secret),
    ),
  );
});
afterAll(async () => {
  agent.destroy();
  await app.close();
  await db.end();
});

/** Connects and sends the headers, but holds back the body until send() is called. */
function openBooking(token: string, i: number) {
  const body = JSON.stringify({ tripId: 1, from: 'AA', to: 'DD' });
  const req = request(`${url}/bookings`, {
    method: 'POST',
    agent,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
      'idempotency-key': `race-key-${i}`,
    },
  });
  const response = new Promise<string>((resolve, reject) => {
    req.on('error', reject);
    req.on('response', (res) => {
      let raw = '';
      res.on('data', (chunk) => (raw += chunk));
      res.on('end', () => resolve(`${res.statusCode} ${JSON.parse(raw).error ?? 'HELD'}`));
    });
  });
  let error: Error | undefined;
  response.catch((e: Error) => (error = e)); // also surfaced by send()
  req.flushHeaders();
  return {
    failure: () => error,
    send: () => {
      req.end(body);
      return response;
    },
  };
}

describe('last-seat race', () => {
  it(`gives one seat to exactly one of ${CLIENTS} buyers`, { timeout: 30_000 }, async () => {
    const clients: ReturnType<typeof openBooking>[] = [];
    for (let start = 0; start < CLIENTS; start += BATCH) {
      const batch = tokens.slice(start, start + BATCH).map((t, j) => openBooking(t, start + j));
      clients.push(...batch);
      // Wait for the server, not the client: the queue can then never exceed one batch.
      while (accepted < clients.length) {
        const error = batch.map((c) => c.failure()).find(Boolean);
        if (error) throw error;
        await sleep(1);
      }
    }
    // Everyone is connected: now they all press "book" at once.
    const results = await Promise.all(clients.map((c) => c.send()));

    const tally: Record<string, number> = {};
    for (const r of results) tally[r] = (tally[r] ?? 0) + 1;
    expect(tally).toEqual({ '201 HELD': 1, '409 SOLD_OUT': CLIENTS - 1 });

    const { rows } = await db.query('SELECT count(*)::int AS n FROM seat_allocations');
    expect(rows[0].n).toBe(1);
  });
});
