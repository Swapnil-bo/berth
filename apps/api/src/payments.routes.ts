import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { bookingParams } from '../../../packages/shared/src/schemas.js';
import { readUser } from './auth.js';
import { confirmHold, findBooking } from './bookings.repo.js';
import type { Config } from './config.js';
import { silentNotifier, type Notify } from './notifications.js';
import { createMockProvider, verify, type PaymentProvider } from './payments.js';

declare module 'fastify' {
  interface FastifyInstance {
    payments: PaymentProvider;
  }
}

export type PaymentOptions = { delayMs?: number; fail?: boolean; deliveries?: number };

const eventSchema = z.object({
  paymentId: z.uuid(),
  bookingId: z.uuid(),
  status: z.enum(['succeeded', 'failed']),
});

export function paymentRoutes(
  app: FastifyInstance,
  db: pg.Pool,
  config: Config,
  options: PaymentOptions = {},
  notify: Notify = silentNotifier,
) {
  const secret = createHmac('sha256', config.JWT_SECRET).update('payment-webhook').digest('hex');
  const payments = createMockProvider({
    secret,
    delayMs: config.PAYMENT_DELAY_MS,
    fail: config.PAYMENT_FAIL,
    ...options,
    deliver: async (body, signature) => {
      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/payment',
        headers: { 'content-type': 'application/json', 'x-signature': signature },
        payload: body,
      });
      if (res.statusCode !== 200) throw new Error(`webhook returned ${res.statusCode}`);
    },
  });
  app.decorate('payments', payments);
  app.addHook('preClose', async () => {
    await payments.settled();
  });

  app.post('/bookings/:id/confirm', async (req, reply) => {
    const user = await readUser(config, req);
    if (!user) return reply.code(401).send({ error: 'unauthorized' });
    const params = bookingParams.safeParse(req.params);
    if (!params.success) return reply.code(400).send({ error: 'invalid input' });
    const booking = await findBooking(db, params.data.id);
    // 404 for someone else's booking too, so ids can't be probed.
    if (booking?.userId !== user.id) return reply.code(404).send({ error: 'NOT_FOUND' });
    if (booking.status === 'CONFIRMED') return { status: 'CONFIRMED' };
    if (!booking.live) return reply.code(409).send({ error: 'HOLD_NOT_ACTIVE' });
    const { paymentId } = await payments.createPayment(params.data.id);
    return reply.code(202).send({ status: 'PAYMENT_PENDING', paymentId });
  });

  // Own scope: the signature covers the exact bytes, so this route needs the raw body.
  app.register(async (scope) => {
    scope.removeContentTypeParser('application/json');
    scope.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) =>
      done(null, body),
    );
    scope.post('/webhooks/payment', async (req, reply) => {
      const raw = String(req.body ?? '');
      if (!verify(secret, raw, String(req.headers['x-signature'] ?? '')))
        return reply.code(401).send({ error: 'bad signature' });
      const event = eventSchema.parse(JSON.parse(raw));
      if (event.status === 'failed') return { result: 'payment_failed' };
      if (await confirmHold(db, event.bookingId)) {
        const fx = notify.effects();
        notify.queue(fx, 'confirmed', event.bookingId);
        await fx.flush();
        return { result: 'confirmed' };
      }
      const booking = await findBooking(db, event.bookingId);
      if (booking?.status === 'CONFIRMED') return { result: 'already_confirmed' };
      req.log.warn(event, 'paid but not held: refund needed');
      return { result: 'refund_required' };
    });
  });
}
