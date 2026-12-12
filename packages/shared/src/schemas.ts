import { z } from 'zod';

const stopCode = z.string().trim().toUpperCase().min(2).max(8);
const positiveInt = z.number().int().positive().max(2_147_483_647);

export const quotas = ['GENERAL', 'LADIES', 'SENIOR'] as const;
export type Quota = (typeof quotas)[number];

// Request schemas
export const tripSearchQuery = z.object({ from: stopCode, to: stopCode, date: z.iso.date() });
export const spanQuery = z.object({ from: stopCode, to: stopCode });
export const tripParams = z.object({ id: z.coerce.number().int().positive().max(2_147_483_647) });
export const createBookingBody = z.object({
  tripId: positiveInt,
  from: stopCode,
  to: stopCode,
  seatId: positiveInt.optional(), // omitted = auto-assign
});
export const bookingParams = z.object({ id: z.uuid() });
export const idempotencyKey = z.string().min(8).max(200);
export type CreateBookingBody = z.infer<typeof createBookingBody>;

// Response types
export type TripSummary = {
  id: number;
  serviceDate: string;
  departsAt: string;
  available: Record<Quota, number>;
};
export type SeatAvailability = {
  seatId: number;
  seatNo: number;
  quota: Quota;
  status: 'free' | 'held' | 'confirmed' | 'mine';
};
export type Booking = {
  id: string;
  tripId: number;
  seatId: number;
  from: string;
  to: string;
  status: 'HELD' | 'CONFIRMED' | 'CANCELLED' | 'EXPIRED';
  expiresAt: string | null;
};
