import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { spanQuery, tripParams, tripSearchQuery } from '../../../packages/shared/src/schemas.js';
import { readUser } from './auth.js';
import { getAvailability } from './availability.js';
import type { Config } from './config.js';
import { searchTrips } from './trips.js';

export function tripRoutes(app: FastifyInstance, db: pg.Pool, config: Config) {
  app.get('/trips', async (req, reply) => {
    const query = tripSearchQuery.safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: 'invalid input' });
    return searchTrips(db, query.data);
  });

  // Public, but a logged-in caller also sees which seats are 'mine'.
  app.get('/trips/:id/availability', async (req, reply) => {
    const params = tripParams.safeParse(req.params);
    const query = spanQuery.safeParse(req.query);
    if (!params.success || !query.success) return reply.code(400).send({ error: 'invalid input' });
    const user = await readUser(config, req);
    // A bad token is an error, not anonymity, so the client knows to refresh.
    if (req.headers.authorization && !user) return reply.code(401).send({ error: 'unauthorized' });
    const seats = await getAvailability(db, params.data.id, query.data, user?.id ?? null);
    if (!seats) return reply.code(404).send({ error: 'no such trip or segment' });
    return seats;
  });
}
