import type { FastifyInstance } from 'fastify';
import { Agent, request } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { SignJWT } from 'jose';
import type pg from 'pg';
import { config } from './helpers.js';

export type BurstRequest = {
  method?: string;
  path: string;
  token?: string;
  headers?: Record<string, string>;
  body?: unknown;
};
export type BurstResponse = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
};

/** Inserts users directly and signs their tokens: hashing hundreds of passwords only slows tests. */
export async function makeUsers(db: pg.Pool, count: number, prefix = 'u') {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO users (email, password_hash)
     SELECT $2 || n || '@test.dev', 'x' FROM generate_series(1, $1::int) n RETURNING id`,
    [count, prefix],
  );
  const secret = new TextEncoder().encode(config.JWT_SECRET);
  return Promise.all(
    rows.map(async (u) => ({
      id: u.id,
      token: await new SignJWT({ role: 'passenger' })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(u.id)
        .setExpirationTime('5m')
        .sign(secret),
    })),
  );
}

/**
 * Sends many real HTTP requests so that they all reach the server at the same moment.
 * macOS queues only about 128 connections the server has not accepted yet, so connections
 * open in batches and the server must accept each batch before the next starts.
 * Only then are all the request bodies sent at once.
 */
export async function burst(
  app: FastifyInstance,
  url: string,
  reqs: BurstRequest[],
  batchSize = 50,
): Promise<BurstResponse[]> {
  const agent = new Agent({ keepAlive: true });
  let accepted = 0;
  const onConnection = () => accepted++;
  app.server.on('connection', onConnection);

  const open = (r: BurstRequest) => {
    const body = r.body === undefined ? '' : JSON.stringify(r.body);
    const req = request(`${url}${r.path}`, {
      method: r.method ?? 'POST',
      agent,
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        ...(r.token && { authorization: `Bearer ${r.token}` }),
        ...r.headers,
      },
    });
    const response = new Promise<BurstResponse>((resolve, reject) => {
      req.on('error', reject);
      req.on('response', (res) => {
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            json: raw ? JSON.parse(raw) : undefined,
          }),
        );
      });
    });
    let error: Error | undefined;
    response.catch((e: Error) => (error = e)); // also surfaced when the response is awaited
    req.flushHeaders();
    return { failure: () => error, send: () => (req.end(body), response) };
  };

  try {
    const opened: ReturnType<typeof open>[] = [];
    for (let start = 0; start < reqs.length; start += batchSize) {
      const batch = reqs.slice(start, start + batchSize).map(open);
      opened.push(...batch);
      while (accepted < opened.length) {
        const error = batch.map((o) => o.failure()).find(Boolean);
        if (error) throw error;
        await sleep(1);
      }
    }
    return await Promise.all(opened.map((o) => o.send()));
  } finally {
    app.server.off('connection', onConnection);
    agent.destroy();
  }
}
