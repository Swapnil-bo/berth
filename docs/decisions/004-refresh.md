# Refresh rotation
Context: Reuse must be detected even under races.
Decision: Atomic claim of used_at; any failed claim revokes the family.
Tradeoff: Two tabs refreshing at once get logged out.
