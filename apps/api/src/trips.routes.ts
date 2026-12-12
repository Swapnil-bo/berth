import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { tripSearchQuery } from '../../../packages/shared/src/schemas.js';
import { searchTrips } from './trips.js';

export function tripRoutes(app: FastifyInstance, db: pg.Pool) {
  app.get('/trips', async (req, reply) => {
    const query = tripSearchQuery.safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: 'invalid input' });
    return searchTrips(db, query.data);
  });
}
