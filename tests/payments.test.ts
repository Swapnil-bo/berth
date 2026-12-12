import { describe, expect, it } from 'vitest';
import { createMockProvider, verify } from '../apps/api/src/payments.js';

const run = async (options: { fail?: boolean; deliveries?: number; delayMs?: number }) => {
  const received: { body: string; signature: string }[] = [];
  const provider = createMockProvider({
    secret: 'test-webhook-secret',
    deliver: async (body, signature) => received.push({ body, signature }),
    ...options,
  });
  const { paymentId } = await provider.createPayment('booking-1');
  const early = received.length;
  await provider.settled();
  return { paymentId, early, received };
};

describe('mock payment provider', () => {
  it('delivers a signed result after the call returns', async () => {
    const { paymentId, early, received } = await run({ delayMs: 10 });
    const [hook] = received;
    expect(early).toBe(0);
    expect(JSON.parse(hook!.body)).toEqual({
      paymentId,
      bookingId: 'booking-1',
      status: 'succeeded',
    });
    expect(verify('test-webhook-secret', hook!.body, hook!.signature)).toBe(true);
  });

  it('rejects a tampered body or a wrong secret', async () => {
    const [hook] = (await run({ fail: true })).received;
    const forged = hook!.body.replace('failed', 'succeeded');
    expect(verify('test-webhook-secret', forged, hook!.signature)).toBe(false);
    expect(verify('other-secret', hook!.body, hook!.signature)).toBe(false);
  });

  it('can deliver the same webhook twice', async () => {
    const { received } = await run({ deliveries: 2 });
    expect(received).toHaveLength(2);
    expect(received[0]).toEqual(received[1]);
  });
});
