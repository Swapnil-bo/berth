import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYSTEM, writeAudit } from '../apps/api/src/audit.js';
import { freshDb } from './helpers.js';

let db: pg.Pool;

beforeAll(async () => {
  db = await freshDb(1);
});
afterAll(() => db.end());

const count = async (entityId: string) =>
  (await db.query('SELECT count(*)::int AS n FROM audit_log WHERE entity_id = $1', [entityId]))
    .rows[0].n;

describe('audit log', () => {
  it('records actor, action, before and after', async () => {
    const c = await db.connect();
    await writeAudit(c, {
      actor: SYSTEM.sweeper,
      action: 'booking.expired',
      entityType: 'booking',
      entityId: 'b-1',
      before: { status: 'HELD' },
      after: { status: 'EXPIRED' },
    });
    c.release();
    const { rows } = await db.query('SELECT * FROM audit_log WHERE entity_id = $1', ['b-1']);
    expect(rows[0]).toMatchObject({
      actor: 'system:sweeper',
      action: 'booking.expired',
      entity_type: 'booking',
      before: { status: 'HELD' },
      after: { status: 'EXPIRED' },
    });
    expect(rows[0].at).toBeInstanceOf(Date);
  });

  it('rolls back with the transaction that wrote it', async () => {
    const c = await db.connect();
    await c.query('BEGIN');
    await writeAudit(c, { actor: 'u', action: 'x', entityType: 'booking', entityId: 'b-2' });
    await c.query('ROLLBACK');
    c.release();
    expect(await count('b-2')).toBe(0);
  });

  it('refuses UPDATE, DELETE and TRUNCATE, even for the table owner', async () => {
    const c = await db.connect();
    await writeAudit(c, { actor: 'u', action: 'x', entityType: 'booking', entityId: 'b-3' });
    c.release();
    const owner = await db.query(
      `SELECT (SELECT tableowner FROM pg_tables WHERE tablename = 'audit_log') = current_user AS owner`,
    );
    expect(owner.rows[0].owner).toBe(true); // this connection owns the table
    for (const sql of ['UPDATE audit_log SET action = $1', 'DELETE FROM audit_log WHERE $1 = $1']) {
      await expect(db.query(sql, ['tampered'])).rejects.toMatchObject({ code: '23001' });
    }
    await expect(db.query('TRUNCATE audit_log')).rejects.toMatchObject({ code: '23001' });
    expect(await count('b-3')).toBe(1);
  });
});
