// Usage: pnpm demo:race [buyers]. Wipes and uses the TEST database only.
import { SignJWT } from 'jose';
import { buildApp } from '../apps/api/src/app.js';
import { config, freshDb } from '../tests/helpers.js';

const buyers = Number(process.argv[2] ?? 200);
if (!Number.isInteger(buyers) || buyers < 1) throw new Error('buyers must be a positive integer');

const db = await freshDb(1); // one trip with exactly one seat
const app = await buildApp(config);
const { rows: users } = await db.query<{ id: string }>(
  `INSERT INTO users (email, password_hash)
   SELECT 'demo' || n || '@test.dev', 'x' FROM generate_series(1, $1::int) n RETURNING id`,
  [buyers],
);
const secret = new TextEncoder().encode(config.JWT_SECRET);
const tokens = await Promise.all(
  users.map((u) =>
    new SignJWT({ role: 'passenger' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(u.id)
      .setExpirationTime('5m')
      .sign(secret),
  ),
);

await app.ready();
console.log(`${buyers} buyers, 1 seat, all pressing "book" at once...`);
const started = performance.now();
const results = await Promise.all(
  tokens.map(async (token, i) => {
    const res = await app.inject({
      method: 'POST',
      url: '/bookings',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': `demo-key-${i}` },
      payload: { tripId: 1, from: 'AA', to: 'DD' },
    });
    return `${res.statusCode} ${res.statusCode === 201 ? 'HELD' : res.json().error}`;
  }),
);
const ms = Math.round(performance.now() - started);

const tally = new Map<string, number>();
for (const r of results) tally.set(r, (tally.get(r) ?? 0) + 1);
for (const [outcome, count] of [...tally].sort()) console.log(`  ${count} x ${outcome}`);
const { rows } = await db.query('SELECT count(*)::int AS n FROM seat_allocations');
console.log(`Seat allocations in the database: ${rows[0].n} (${ms} ms)`);

process.exitCode = tally.get('201 HELD') === 1 && rows[0].n === 1 ? 0 : 1;
await app.close();
await db.end();
