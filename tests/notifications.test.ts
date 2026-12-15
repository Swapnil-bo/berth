import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBooking } from '../apps/api/src/bookings.service.js';
import { createMemorySender, type EmailSender } from '../apps/api/src/email.js';
import { Notifier, type EmailKind } from '../apps/api/src/notifications.js';
import { freshDb } from './helpers.js';

let db: pg.Pool;
let bookingId: string;
const errors: unknown[] = [];
const log = { error: (obj: unknown) => void errors.push(obj) };

beforeAll(async () => {
  db = await freshDb(1);
  const { rows } = await db.query(
    "INSERT INTO users (email, password_hash) VALUES ('n@test.dev', 'x') RETURNING id",
  );
  bookingId = (
    await createBooking(db, rows[0].id, { tripId: 1, from: 'AA', to: 'DD' }, 'notify-key-1')
  ).id;
});
afterAll(() => db.end());

describe('notifier', () => {
  it('sends nothing until the effects are flushed, then the right email', async () => {
    const sender = createMemorySender();
    const notifier = new Notifier(db, sender, log);
    const fx = notifier.effects();
    notifier.queue(fx, 'hold_created', bookingId);
    expect(sender.sent).toHaveLength(0);
    await fx.flush();
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]).toMatchObject({ to: 'n@test.dev', subject: 'Seat held: A to D' });
    expect(sender.sent[0]?.text).toContain('Seat 1');
  });

  it('writes a different subject for every kind', async () => {
    const sender = createMemorySender();
    const notifier = new Notifier(db, sender, log);
    const fx = notifier.effects();
    const kinds: EmailKind[] = [
      'hold_created',
      'confirmed',
      'cancelled',
      'expired',
      'waitlist_promoted',
    ];
    for (const kind of kinds) notifier.queue(fx, kind, bookingId);
    await fx.flush();
    expect(new Set(sender.sent.map((m) => m.subject)).size).toBe(5);
    expect(sender.sent[4]?.text).toContain('5 minutes');
  });

  it('discards queued emails when the transaction rolled back', async () => {
    const sender = createMemorySender();
    const notifier = new Notifier(db, sender, log);
    const fx = notifier.effects();
    notifier.queue(fx, 'confirmed', bookingId);
    fx.discard();
    await fx.flush();
    expect(sender.sent).toHaveLength(0);
  });

  it('logs a failing sender and carries on', async () => {
    errors.length = 0;
    const broken: EmailSender = {
      send: async () => {
        throw new Error('smtp is down');
      },
    };
    const notifier = new Notifier(db, broken, log);
    const fx = notifier.effects();
    notifier.queue(fx, 'confirmed', bookingId);
    notifier.queue(fx, 'cancelled', bookingId);
    await expect(fx.flush()).resolves.toBeUndefined();
    expect(errors).toHaveLength(2);
  });
});
