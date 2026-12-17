import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import {
  bookingParams,
  createBookingBody,
  idempotencyKey,
} from '../../../packages/shared/src/schemas.js';
import { readUser } from './auth.js';
import { cancelBooking, findBooking } from './bookings.repo.js';
import { BookingError, createBooking } from './bookings.service.js';
import type { Config } from './config.js';
import { silentNotifier, type Notify } from './notifications.js';

export function bookingRoutes(
  app: FastifyInstance,
  db: pg.Pool,
  config: Config,
  notify: Notify = silentNotifier,
) {
  app.post('/bookings', async (req, reply) => {
    const user = await readUser(config, req);
    if (!user) return reply.code(401).send({ error: 'unauthorized' });
    const key = idempotencyKey.safeParse(req.headers['idempotency-key']);
    if (!key.success) return reply.code(400).send({ error: 'IDEMPOTENCY_KEY_REQUIRED' });
    const body = createBookingBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid input' });
    try {
      const { replayed, ...booking } = await createBooking(
        db,
        user.id,
        body.data,
        key.data,
        undefined,
        notify,
      );
      if (replayed) return reply.code(200).header('Idempotent-Replay', 'true').send(booking);
      return reply.code(201).send(booking);
    } catch (e) {
      if (e instanceof BookingError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.delete('/bookings/:id', async (req, reply) => {
    const user = await readUser(config, req);
    if (!user) return reply.code(401).send({ error: 'unauthorized' });
    const params = bookingParams.safeParse(req.params);
    if (!params.success) return reply.code(400).send({ error: 'invalid input' });
    const { id } = params.data;
    const isAdmin = user.role === 'admin';
    if (await cancelBooking(db, id, user.id, isAdmin, notify)) return reply.code(204).send();

    const booking = await findBooking(db, id);
    if (!booking || (!isAdmin && booking.userId !== user.id))
      return reply.code(404).send({ error: 'NOT_FOUND' });
    // Repeating a cancel is harmless; an expired booking has nothing to cancel.
    if (booking.status === 'CANCELLED') return reply.code(204).send();
    return reply.code(409).send({ error: 'NOT_CANCELLABLE' });
  });
}
