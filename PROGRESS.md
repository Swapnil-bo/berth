## Current phase
Phase 1 complete on Linux; M1 verification pending. Next: Phase 2.

## Done
- [x] Monorepo, env config, /healthz
- [x] Schema and up/down migrations, seed, host check
- [x] Auth with rotation, reuse detection, RBAC
- [ ] Run scripts/setup-mac.sh on the M1 (twice)
- [ ] Run `pnpm run check:host <url>` against Neon or Supabase

## Decisions
See docs/decisions/001 to 005.

## Open issues
- `pnpm setup` is a pnpm built-in. Use `pnpm run setup`, or `bash scripts/setup-mac.sh` on a clean machine.
- TypeScript pinned to 5.9: typescript-eslint rejects TS 7.
- No rate limit on auth routes until Phase 4.

## How to resume
On the M1: `bash scripts/setup-mac.sh && pnpm test`, then paste Phase 2.

## Commands
pnpm run setup | pnpm dev | pnpm run migrate | pnpm run seed | pnpm test | pnpm typecheck | pnpm lint
