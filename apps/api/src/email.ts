import nodemailer from 'nodemailer';
import type { Config } from './config.js';

export type Email = { to: string; subject: string; text: string };
export interface EmailSender {
  send(email: Email): Promise<void>;
}
export type MemorySender = EmailSender & { sent: Email[] };

/** Mailpit locally: SMTP on localhost:1025, inbox UI on :8025. */
export function createSmtpSender(url: string, from: string): EmailSender {
  const transport = nodemailer.createTransport(url);
  return {
    async send(m) {
      await transport.sendMail({ from, to: m.to, subject: m.subject, text: m.text });
    },
  };
}

/** Resend's REST API with plain fetch, so there is no SDK to install. */
export function createResendSender(o: {
  apiKey: string;
  from: string;
  fetch?: typeof fetch;
}): EmailSender {
  const doFetch = o.fetch ?? fetch;
  return {
    async send(m) {
      const res = await doFetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: `Bearer ${o.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from: o.from, to: [m.to], subject: m.subject, text: m.text }),
      });
      if (!res.ok) throw new Error(`Resend returned ${res.status}: ${await res.text()}`);
    },
  };
}

/** Keeps what it was asked to send, for tests. */
export function createMemorySender(): MemorySender {
  const sent: Email[] = [];
  return {
    sent,
    async send(m) {
      sent.push(m);
    },
  };
}

/** EMAIL_PROVIDER picks the sender. Default: memory under test, SMTP (Mailpit) otherwise. */
export function createEmailSender(config: Config): EmailSender {
  const from = config.EMAIL_FROM ?? 'Berth <noreply@berth.local>';
  const provider = config.EMAIL_PROVIDER ?? (config.NODE_ENV === 'test' ? 'memory' : 'smtp');
  if (provider === 'memory') return createMemorySender();
  if (provider === 'smtp')
    return createSmtpSender(config.SMTP_URL ?? 'smtp://localhost:1025', from);
  if (!config.RESEND_API_KEY) throw new Error('EMAIL_PROVIDER=resend needs RESEND_API_KEY');
  return createResendSender({ apiKey: config.RESEND_API_KEY, from });
}
