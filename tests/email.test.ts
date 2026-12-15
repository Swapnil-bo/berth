import { describe, expect, it } from 'vitest';
import {
  createEmailSender,
  createMemorySender,
  createResendSender,
  type Email,
} from '../apps/api/src/email.js';
import { config } from './helpers.js';

const mail: Email = { to: 'a@test.dev', subject: 'Hello', text: 'Body' };

describe('email senders', () => {
  it('memory sender keeps what it was given', async () => {
    const sender = createMemorySender();
    await sender.send(mail);
    expect(sender.sent).toEqual([mail]);
  });

  it('resend sender posts the expected request', async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    await createResendSender({ apiKey: 'key', from: 'Berth <b@x.dev>', fetch: fakeFetch }).send(
      mail,
    );
    expect(seen?.url).toBe('https://api.resend.com/emails');
    expect(seen?.init.headers).toMatchObject({ authorization: 'Bearer key' });
    expect(JSON.parse(String(seen?.init.body))).toEqual({
      from: 'Berth <b@x.dev>',
      to: ['a@test.dev'],
      subject: 'Hello',
      text: 'Body',
    });
  });

  it('resend sender throws when the API refuses', async () => {
    const fakeFetch = (async () =>
      new Response('nope', { status: 422 })) as unknown as typeof fetch;
    const sender = createResendSender({ apiKey: 'k', from: 'f', fetch: fakeFetch });
    await expect(sender.send(mail)).rejects.toThrow('422');
  });

  it('EMAIL_PROVIDER picks the adapter', () => {
    const make = (extra: object) => createEmailSender({ ...config, ...extra });
    expect(make({})).toHaveProperty('sent'); // memory under test
    expect(make({ EMAIL_PROVIDER: 'smtp' })).not.toHaveProperty('sent');
    expect(() => make({ EMAIL_PROVIDER: 'resend' })).toThrow('RESEND_API_KEY');
    expect(make({ EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 'k' })).toBeDefined();
  });
});
