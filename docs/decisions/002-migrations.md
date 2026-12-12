# Own migration runner
Context: Hand-written SQL with up/down is enough.
Decision: About 40 lines, one transaction, xact advisory lock.
Tradeoff: No CREATE INDEX CONCURRENTLY.
