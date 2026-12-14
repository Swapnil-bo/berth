## Current phase
Phase 2 complete and verified on the M1. Next: Phase 3.

## Done
- [x] Phase 1: schema, auth, seed, setup
- [x] Search, availability, hold, confirm, cancel
- [x] Concurrency tests, demo:race, docs/concurrency.md

## Decisions
docs/decisions 001 to 007. Design notes in docs/concurrency.md.

## Open issues
- Run `pnpm run check:host <url>` against Neon or Supabase.
- Idempotency replay, sweeper, waitlist, quotas, audit log: Phase 3.
- No auth rate limit until Phase 4.

## How to resume
Start Phase 3.

## Commands
pnpm run setup | pnpm dev | pnpm test | pnpm demo:race | pnpm typecheck | pnpm lint
