import type pg from 'pg';
import { Effects, type Logger } from './effects.js';
import type { EmailSender } from './email.js';

export type EmailKind =
  'hold_created' | 'confirmed' | 'cancelled' | 'expired' | 'waitlist_promoted';

export interface Notify {
  effects(): Effects;
  /** Queues an email for after COMMIT. Nothing is looked up or sent until then. */
  queue(fx: Effects, kind: EmailKind, bookingId: string): void;
}

type Details = {
  email: string;
  fromName: string;
  toName: string;
  seatNo: number | null;
  departsAt: Date;
  expiresAt: Date | null;
};

const LOAD = `
  SELECT u.email, fs.name AS "fromName", xs.name AS "toName", s.seat_no AS "seatNo",
         t.departs_at AS "departsAt", b.expires_at AS "expiresAt"
  FROM bookings b
  JOIN users u ON u.id = b.user_id
  JOIN trips t ON t.id = b.trip_id
  JOIN trip_stops f ON f.trip_id = b.trip_id AND f.seq = b.from_seq
  JOIN stops fs ON fs.id = f.stop_id
  JOIN trip_stops x ON x.trip_id = b.trip_id AND x.seq = b.to_seq
  JOIN stops xs ON xs.id = x.stop_id
  LEFT JOIN seat_allocations a ON a.booking_id = b.id
  LEFT JOIN seats s ON s.id = a.seat_id
  WHERE b.id = $1`;

const when = (d: Date) => d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

export function render(kind: EmailKind, d: Details) {
  const trip = `${d.fromName} to ${d.toName}`;
  const seat = d.seatNo === null ? 'A seat' : `Seat ${d.seatNo}`;
  const departs = `Departure: ${when(d.departsAt)} (IST).`;
  switch (kind) {
    case 'hold_created':
      return {
        subject: `Seat held: ${trip}`,
        text: `${seat} is held for you, ${trip}. ${departs}\nPay before ${d.expiresAt ? when(d.expiresAt) : 'the hold ends'} or it is released.`,
      };
    case 'confirmed':
      return {
        subject: `Booking confirmed: ${trip}`,
        text: `Your booking is confirmed: ${seat}, ${trip}. ${departs}`,
      };
    case 'cancelled':
      return {
        subject: `Booking cancelled: ${trip}`,
        text: `Your booking for ${seat}, ${trip}, has been cancelled.`,
      };
    case 'expired':
      return {
        subject: `Hold expired: ${trip}`,
        text: `Your hold on ${seat}, ${trip}, ran out and the seat was released.`,
      };
    case 'waitlist_promoted':
      return {
        subject: `A seat is available: ${trip}`,
        text: `Good news: ${seat} is now held for you, ${trip}. You have 5 minutes to pay. ${departs}`,
      };
  }
}

export class Notifier implements Notify {
  constructor(
    private db: pg.Pool,
    private sender: EmailSender,
    private log: Logger,
  ) {}

  effects() {
    return new Effects(this.log);
  }

  queue(fx: Effects, kind: EmailKind, bookingId: string) {
    fx.add(async () => {
      const { rows } = await this.db.query<Details>(LOAD, [bookingId]);
      if (rows[0]) await this.sender.send({ to: rows[0].email, ...render(kind, rows[0]) });
    });
  }
}

/** Does nothing: the default when no email sender is wired in. */
export const silentNotifier: Notify = {
  effects: () => new Effects({ error: () => {} }),
  queue: () => {},
};
