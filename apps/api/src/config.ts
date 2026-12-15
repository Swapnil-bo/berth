import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  JWT_SECRET: z.string().min(32),
  PORT: z.coerce.number().default(4000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PAYMENT_DELAY_MS: z.coerce.number().int().min(0).optional(),
  PAYMENT_FAIL: z.stringbool().optional(),
  PG_POOL_MAX: z.coerce.number().int().min(2).optional(),
  PG_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).optional(),
  EMAIL_PROVIDER: z.enum(['smtp', 'resend', 'memory']).optional(),
  EMAIL_FROM: z.string().optional(),
  SMTP_URL: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
});
export type Config = z.infer<typeof schema>;
export const loadConfig = (env: NodeJS.ProcessEnv = process.env): Config => schema.parse(env);
