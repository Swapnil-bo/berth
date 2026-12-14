# Concurrency design

## Guarantee
`no_double_sell` is a GiST exclusion constraint on (trip, seat, span) over HELD and CONFIRMED rows.
It holds for every writer, including buggy code and manual SQL.

## Why READ COMMITTED + constraint, not SERIALIZABLE + retries
SERIALIZABLE would also prevent double-selling, but only if every writer used it, and a booking
rush would cause many serialization failures (40001) to retry. The constraint states the exact rule
we care about and is checked at any isolation level.

## Why not only SELECT ... FOR UPDATE on seat rows
Gains of the constraint: range aware, enforced by the database, nothing for a code path to forget.
Losses: conflicts surface as errors (23P01) that need a retry, the GiST index costs more to write
than a btree, it is Postgres specific, and it gives no queue order or fairness.

We still lock the per-trip seat row, as an optimisation only:
- `SKIP LOCKED` sends concurrent buyers to different seats without waiting.
- A skipped seat may still fit (A->B next to B->D), so before reporting sold out we retry once
  with a blocking lock. Without this, adjacent buyers can get a false "sold out".
- `FOR NO KEY UPDATE` blocks other pickers but not foreign key checks.

## Timeline: two users, same seat, overlapping segments
1. A begins, inserts its booking, locks the seat row.
2. B begins, inserts its booking, skips the locked seat and finds nothing. It rolls back.
3. B retries without SKIP LOCKED and waits on A's row lock.
4. A inserts the allocation and commits.
5. B gets the lock. Its statement snapshot predates A's commit, so the seat still looks free.
6. B inserts. The constraint finds A's committed row and raises 23P01.
7. B rolls back, excludes that seat, finds no other, and returns 409.

Without the app lock, B's insert would itself wait for A's transaction, then fail if A committed
or succeed if A rolled back. A deadlock (40P01) is possible in rare interleavings and is retried.

## Holds and expiry
A hold lasts 5 minutes. Reads ignore expired holds; booking flips overlapping ones to EXPIRED in
the same transaction. Confirm is one statement that requires an unexpired HELD row. A booking and a
confirm racing at the boundary can both fail, but never both succeed.

## Sizing
Pool of 20 (Postgres allows 100). Excess requests queue, with a 10 s connect timeout.

## Evidence
- `tests/race.test.ts`: 200 HTTP buyers, 1 seat: 1 x 201, 199 x 409.
- `pnpm demo:race`: same outcome in 5 of 5 runs, median 120 ms. Measured locally on MacBook Air M1,
  load generator + API + Postgres on one host, in-process requests (no network).

## Limits
One seat per booking. Duplicate Idempotency-Key returns 409 (replay arrives in Phase 3). Two
confirms before the webhook lands would start two payments; preventing that needs a payments table.
