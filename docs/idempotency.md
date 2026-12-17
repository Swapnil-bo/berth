# Idempotent bookings

## Contract
`POST /bookings` requires an `Idempotency-Key` header. Keys are unique per user. A request is
fingerprinted as sha256 of `[tripId, from, to, seatId or null]`.

| Situation | Response |
| --- | --- |
| First request with this key | 201 and the new booking |
| Same key, same request | 200, the original booking as it is now, header `Idempotent-Replay: true` |
| Same key, different request | 422 `IDEMPOTENCY_KEY_REUSED` |

## How it works
1. **Fast path.** Look up `(user, key)` before taking a connection or any lock. A finished request
   is answered from this read alone.
2. **Race path.** The `UNIQUE (user_id, idempotency_key)` index decides the winner. The booking row
   is inserted first, before a seat is chosen. A concurrent duplicate blocks on that index until the
   winner finishes.
   - Winner commits: the loser gets 23505 for that constraint, re-reads the winner and replays it.
   - Winner rolls back (sold out, say): the loser's insert goes through and it runs for itself.

## Failed attempts leave no record
A request that fails (sold out, 404) rolls back completely, including its booking row. Retrying the
same key runs again. This is deliberate: "sold out" is a state that changes, and remembering it
would force clients to invent new keys. Safe, because a failed request had no side effects.

## Replays show the current state
A replay returns the booking as it is now (confirmed, cancelled, expired), not a stale snapshot.

## Can waiting duplicates starve the connection pool?
Blocked duplicates each hold one pooled connection while they wait. They can only wait on a winner
that already holds its own connection and finishes with COMMIT using only that connection (the
post-commit email runs after commit, once the connection is released). So there is no circular
wait. The worst case is lower throughput while the pool of 20 is busy, not a deadlock. Replays that
hit the fast path hold a connection only for one short read.

## Evidence
`tests/idempotency.test.ts`: 500 real HTTP requests (50 keys x 10 copies) create exactly 50
bookings, one seat each, with every copy answered by the same booking id and zero 5xx. Also covered:
422 on a changed request (sequential and racing), a client that aborts mid-request and retries,
retrying a failed request after a seat frees up, and two users with the same key.
Measured locally on MacBook Air M1, load generator + API + Postgres on one host: the 500-request
test ran in 727 ms.

## Not covered
Keys never expire (they live as long as the booking). Confirm and webhook handling have their own
rules. Charging twice for two confirms is a separate problem from duplicate bookings.
