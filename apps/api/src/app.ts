import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { Redis } from 'ioredis';
import pg from 'pg';
import { authRoutes, requireRole } from './auth.js';
import { bookingRoutes } from './bookings.routes.js';
import { createEmailSender, type EmailSender } from './email.js';
import { Notifier } from './notifications.js';
import { paymentRoutes, type PaymentOptions } from './payments.routes.js';
import { tripRoutes } from './trips.routes.js';
import type { Config } from './config.js';

export async function buildApp(config: Config, payment: PaymentOptions = {}, email?: EmailSender) {
  const app = Fastify({ logger: config.NODE_ENV !== 'test' });
  const db = new pg.Pool({
    connectionString: config.DATABASE_URL,
    // Postgres allows 100 connections. 20 leaves room for a worker and psql.
    max: config.PG_POOL_MAX ?? 20,
    // Under a rush, requests queue for a connection; waiting beats a 500.
    connectionTimeoutMillis: config.PG_CONNECT_TIMEOUT_MS ?? 10_000,
  });
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1, enableOfflineQueue: true });
  db.on('error', (e) => app.log.error(e));
  redis.on('error', (e) => app.log.warn(e.message));
  app.addHook('onClose', async () => {
    redis.disconnect();
    await db.end();
  });
  await app.register(cookie);
  const notify = new Notifier(db, email ?? createEmailSender(config), app.log);
  authRoutes(app, db, config);
  tripRoutes(app, db, config);
  bookingRoutes(app, db, config, notify);
  paymentRoutes(app, db, config, payment, notify);

  app.get('/healthz', async (_req, reply) => {
    const up = (p: Promise<unknown>) =>
      p.then(
        () => 'ok',
        () => 'down',
      );
    const [postgres, redisStatus] = await Promise.all([up(db.query('SELECT 1')), up(redis.ping())]);
    // Redis is not a source of truth: losing it degrades, only Postgres makes us unhealthy.
    return reply.code(postgres === 'ok' ? 200 : 503).send({ postgres, redis: redisStatus });
  });
  // Role probe until Phase 4 adds the real admin routes.
  app.get('/admin/ping', { preHandler: requireRole(config, 'admin') }, async () => ({ ok: true }));
  return app;
}
