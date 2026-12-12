import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { createBookingBody, idempotencyKey } from '../../../packages/shared/src/schemas.js';
import { readUser } from './auth.js';
import { BookingError, createBooking } from './bookings.service.js';
import type { Config } from './config.js';

export function bookingRoutes(app: FastifyInstance, db: pg.Pool, config: Config) {
  app.post('/bookings', async (req, reply) => {
    const user = await readUser(config, req);
    if (!user) return reply.code(401).send({ error: 'unauthorized' });
    const key = idempotencyKey.safeParse(req.headers['idempotency-key']);
    if (!key.success) return reply.code(400).send({ error: 'IDEMPOTENCY_KEY_REQUIRED' });
    const body = createBookingBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid input' });
    try {
      return reply.code(201).send(await createBooking(db, user.id, body.data, key.data));
    } catch (e) {
      if (e instanceof BookingError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });
}
