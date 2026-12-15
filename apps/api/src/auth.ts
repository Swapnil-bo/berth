import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { jwtVerify, SignJWT } from 'jose';
import type pg from 'pg';
import { z } from 'zod';
import { roles, type Role } from '../../../packages/shared/src/index.js';
import type { Config } from './config.js';

const COOKIE = 'refresh_token';
const REFRESH_MS = 30 * 24 * 3600 * 1000;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((ok, fail) =>
    scrypt(password, salt, 64, (e, key) => (e ? fail(e) : ok(key))),
  );

async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await derive(password, salt)).toString('hex')}`;
}
async function checkPassword(password: string, stored: string) {
  const [salt = '', key = ''] = stored.split(':');
  return timingSafeEqual(await derive(password, Buffer.from(salt, 'hex')), Buffer.from(key, 'hex'));
}

export async function readUser(config: Config, req: FastifyRequest) {
  try {
    const token = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
    const secret = new TextEncoder().encode(config.JWT_SECRET);
    const { payload } = await jwtVerify(token, secret, { algorithms: ['HS256'] });
    return { id: z.uuid().parse(payload.sub), role: z.enum(roles).parse(payload.role) };
  } catch {
    return null;
  }
}

export function requireRole(config: Config, ...allowed: Role[]) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const user = await readUser(config, req);
    if (!user) return reply.code(401).send({ error: 'unauthorized' });
    if (!allowed.includes(user.role)) return reply.code(403).send({ error: 'forbidden' });
  };
}

export function authRoutes(app: FastifyInstance, db: pg.Pool, config: Config) {
  const secret = new TextEncoder().encode(config.JWT_SECRET);
  const credentials = z.object({
    email: z.string().email().toLowerCase(),
    password: z.string().min(10).max(200),
  });
  // Optional profile fields, used only for quota eligibility.
  const registration = credentials.extend({
    gender: z.enum(['female', 'male', 'other']).optional(),
    dateOfBirth: z.iso
      .date()
      .refine((d) => d >= '1900-01-01' && d <= new Date().toISOString().slice(0, 10))
      .optional(),
  });
  const cookie = {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.NODE_ENV === 'production',
    path: '/auth',
  } as const;

  async function issue(reply: FastifyReply, user: { id: string; role: Role }, family: string) {
    const refresh = randomBytes(32).toString('base64url');
    await db.query(
      'INSERT INTO refresh_tokens (token_hash, family_id, user_id, expires_at) VALUES ($1,$2,$3,$4)',
      [sha(refresh), family, user.id, new Date(Date.now() + REFRESH_MS)],
    );
    const accessToken = await new SignJWT({ role: user.role })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user.id)
      .setIssuedAt()
      .setExpirationTime('15m')
      .sign(secret);
    reply.setCookie(COOKIE, refresh, { ...cookie, maxAge: REFRESH_MS / 1000 });
    return { accessToken };
  }
  const revokeFamily = (hash: string) =>
    db.query(
      `UPDATE refresh_tokens SET revoked_at = now()
       WHERE family_id = (SELECT family_id FROM refresh_tokens WHERE token_hash = $1)`,
      [hash],
    );

  app.post('/auth/register', async (req, reply) => {
    const body = registration.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid input' });
    const { email, password, gender, dateOfBirth } = body.data;
    const { rows } = await db.query(
      `INSERT INTO users (email, password_hash, gender, date_of_birth) VALUES ($1,$2,$3,$4)
       ON CONFLICT (email) DO NOTHING RETURNING id, role`,
      [email, await hashPassword(password), gender ?? null, dateOfBirth ?? null],
    );
    if (!rows[0]) return reply.code(409).send({ error: 'email taken' });
    return reply.code(201).send(await issue(reply, rows[0], randomUUID()));
  });

  app.post('/auth/login', async (req, reply) => {
    const body = credentials.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid input' });
    const { rows } = await db.query('SELECT id, role, password_hash FROM users WHERE email = $1', [
      body.data.email,
    ]);
    if (!rows[0] || !(await checkPassword(body.data.password, rows[0].password_hash)))
      return reply.code(401).send({ error: 'bad credentials' });
    return issue(reply, rows[0], randomUUID());
  });

  app.post('/auth/refresh', async (req, reply) => {
    const hash = sha(req.cookies[COOKIE] ?? '');
    // Claim and insert the successor in one transaction, so a concurrent reuse
    // blocks on the row lock and then revokes the successor too.
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `UPDATE refresh_tokens t SET used_at = now() FROM users u
         WHERE t.token_hash = $1 AND u.id = t.user_id AND t.used_at IS NULL
           AND t.revoked_at IS NULL AND t.expires_at > now()
         RETURNING u.id, u.role, t.family_id`,
        [hash],
      );
      const row = rows[0];
      if (!row) {
        await client.query('ROLLBACK');
        await revokeFamily(hash);
        return reply.code(401).send({ error: 'invalid refresh token' });
      }
      const next = randomBytes(32).toString('base64url');
      await client.query(
        'INSERT INTO refresh_tokens (token_hash, family_id, user_id, expires_at) VALUES ($1,$2,$3,$4)',
        [sha(next), row.family_id, row.id, new Date(Date.now() + REFRESH_MS)],
      );
      await client.query('COMMIT');
      const accessToken = await new SignJWT({ role: row.role })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(row.id)
        .setIssuedAt()
        .setExpirationTime('15m')
        .sign(secret);
      reply.setCookie(COOKIE, next, { ...cookie, maxAge: REFRESH_MS / 1000 });
      return { accessToken };
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  });

  app.post('/auth/logout', async (req, reply) => {
    await revokeFamily(sha(req.cookies[COOKIE] ?? ''));
    reply.clearCookie(COOKIE, cookie);
    return reply.code(204).send();
  });
}
