import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';

const dir = new URL('../db/migrations/', import.meta.url);

export async function migrate(url: string, direction: 'up' | 'down' = 'up') {
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  try {
    // One transaction with an xact-scoped lock, so it is safe behind pgbouncer.
    await db.query('BEGIN');
    await db.query('SELECT pg_advisory_xact_lock(727001)');
    await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');
    const done = new Set(
      (await db.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name),
    );
    const names = readdirSync(dir)
      .filter((f) => f.endsWith('.up.sql'))
      .map((f) => f.replace('.up.sql', ''))
      .sort();
    for (const name of direction === 'up' ? names : names.reverse()) {
      if (done.has(name) === (direction === 'up')) continue;
      await db.query(readFileSync(new URL(`${name}.${direction}.sql`, dir), 'utf8'));
      await db.query(
        direction === 'up'
          ? 'INSERT INTO schema_migrations VALUES ($1)'
          : 'DELETE FROM schema_migrations WHERE name = $1',
        [name],
      );
    }
    await db.query('COMMIT');
  } finally {
    await db.end();
  }
}

if (process.argv[1]?.endsWith('migrate.ts')) {
  await migrate(process.env.DATABASE_URL!, process.argv[2] === 'down' ? 'down' : 'up');
}
