import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../apps/api/src/app.js';
import { config, DATE, freshDb, insertBooking } from './helpers.js';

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

const free = async (from: string, to: string) => {
  const res = await app.inject({ url: `/trips?from=${from}&to=${to}&date=${DATE}` });
  return res.json()[0]?.available.GENERAL;
};

describe('GET /trips', () => {
  it('counts a booked seat only for overlapping spans', async () => {
    await insertBooking(db, { seat: 1, from: 1, to: 2, status: 'CONFIRMED' });
    expect(await free('AA', 'DD')).toBe(1);
    expect(await free('AA', 'BB')).toBe(1);
    expect(await free('BB', 'DD')).toBe(2);
  });

  it('counts live holds as taken and expired holds as free', async () => {
    await insertBooking(db, { seat: 2, from: 2, to: 3, status: 'HELD', ttl: -1 });
    expect(await free('BB', 'CC')).toBe(2);
    await insertBooking(db, { seat: 2, from: 3, to: 4, status: 'HELD' });
    expect(await free('CC', 'DD')).toBe(1);
  });

  it('returns nothing for a reversed journey and 400 for bad input', async () => {
    const reversed = await app.inject({ url: `/trips?from=DD&to=AA&date=${DATE}` });
    expect(reversed.json()).toEqual([]);
    expect((await app.inject({ url: '/trips?from=AA' })).statusCode).toBe(400);
  });
});
