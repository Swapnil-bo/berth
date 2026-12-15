import type pg from 'pg';

/** A user id, or a system process such as `system:sweeper`. */
export type Actor = string;
export const SYSTEM = {
  sweeper: 'system:sweeper',
  webhook: 'system:webhook',
  lazyExpiry: 'system:lazy-expiry',
} as const;

/**
 * Writes one audit row. Takes a transaction's client, never the pool, so the row
 * commits or rolls back together with the state change it describes.
 */
export async function writeAudit(
  c: Pick<pg.PoolClient, 'query'>,
  e: {
    actor: Actor;
    action: string;
    entityType: string;
    entityId: string;
    before?: unknown;
    after?: unknown;
  },
) {
  await c.query(
    `INSERT INTO audit_log (actor, action, entity_type, entity_id, before, after)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)`,
    [
      e.actor,
      e.action,
      e.entityType,
      e.entityId,
      e.before === undefined ? null : JSON.stringify(e.before),
      e.after === undefined ? null : JSON.stringify(e.after),
    ],
  );
}
