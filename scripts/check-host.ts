import pg from 'pg';

// Everything runs in one rolled-back transaction: nothing is left on the host.
const db = new pg.Client({ connectionString: process.argv[2] ?? process.env.DATABASE_URL });
await db.connect();
let ok = false;
try {
  await db.query('BEGIN');
  await db.query('CREATE EXTENSION IF NOT EXISTS btree_gist');
  await db.query(
    'CREATE TEMP TABLE probe (seat int, span int4range, EXCLUDE USING gist (seat WITH =, span WITH &&))',
  );
  await db.query("INSERT INTO probe VALUES (1,'[1,3)'), (1,'[3,4)')");
  await db.query("INSERT INTO probe VALUES (1,'[2,4)')");
} catch (e) {
  ok = (e as { code?: string }).code === '23P01';
  if (!ok) console.error(e);
} finally {
  await db.query('ROLLBACK');
  await db.end();
}
console.log(ok ? 'PASS: btree_gist works, overlap raised 23P01' : 'FAIL');
process.exitCode = ok ? 0 : 1;
