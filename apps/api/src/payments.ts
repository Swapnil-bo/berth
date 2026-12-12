import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

export type PaymentEvent = {
  paymentId: string;
  bookingId: string;
  status: 'succeeded' | 'failed';
};

export const sign = (secret: string, body: string) =>
  createHmac('sha256', secret).update(body).digest('hex');

export function verify(secret: string, body: string, signature: string) {
  const expected = Buffer.from(sign(secret, body));
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Pretends to be a payment company: answers now, reports the result later by webhook. */
export function createMockProvider(o: {
  secret: string;
  deliver: (body: string, signature: string) => Promise<unknown>;
  delayMs?: number;
  fail?: boolean;
  deliveries?: number;
}) {
  const pending = new Set<Promise<unknown>>();
  return {
    async createPayment(bookingId: string) {
      const paymentId = randomUUID();
      const status = o.fail ? 'failed' : 'succeeded';
      const body = JSON.stringify({ paymentId, bookingId, status } satisfies PaymentEvent);
      const job: Promise<unknown> = (async () => {
        await sleep(o.delayMs ?? 0);
        for (let i = 0; i < (o.deliveries ?? 1); i++) await o.deliver(body, sign(o.secret, body));
      })()
        .catch((e) => console.error('webhook delivery failed', e))
        .finally(() => pending.delete(job));
      pending.add(job);
      return { paymentId };
    },
    /** Resolves once every scheduled webhook has been delivered. */
    settled: () => Promise.all(pending),
  };
}
export type PaymentProvider = ReturnType<typeof createMockProvider>;
