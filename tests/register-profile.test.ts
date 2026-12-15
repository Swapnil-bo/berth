import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../apps/api/src/app.js';
import { config, freshDb } from './helpers.js';

let db: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;

beforeAll(async () => {
  db = await freshDb(1);
  app = await buildApp(config);
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const register = (email: string, extra: object = {}) =>
  app.inject({
    method: 'POST',
    url: '/auth/register',
    payload: { email, password: 'correct-horse-battery', ...extra },
  });
const profile = async (email: string) =>
  (await db.query('SELECT gender, date_of_birth::text AS dob FROM users WHERE email = $1', [email]))
    .rows[0];

describe('register profile fields', () => {
  it('stores gender and date of birth when given', async () => {
    const res = await register('a@test.dev', { gender: 'female', dateOfBirth: '1960-05-01' });
    expect(res.statusCode).toBe(201);
    expect(await profile('a@test.dev')).toEqual({ gender: 'female', dob: '1960-05-01' });
  });

  it('leaves them empty when omitted', async () => {
    expect((await register('b@test.dev')).statusCode).toBe(201);
    expect(await profile('b@test.dev')).toEqual({ gender: null, dob: null });
  });

  it('rejects bad values', async () => {
    expect((await register('c@test.dev', { gender: 'robot' })).statusCode).toBe(400);
    expect((await register('d@test.dev', { dateOfBirth: '2999-01-01' })).statusCode).toBe(400);
    expect((await register('e@test.dev', { dateOfBirth: '1850-01-01' })).statusCode).toBe(400);
    expect((await register('f@test.dev', { dateOfBirth: 'yesterday' })).statusCode).toBe(400);
  });
});
