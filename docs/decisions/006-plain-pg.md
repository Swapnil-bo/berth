# Plain pg, no Kysely
Context: Kysely was installed but unused.
Decision: Remove it; hand-written SQL with pg.
Tradeoff: Row types are declared by hand.
