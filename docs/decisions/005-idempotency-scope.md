# Key unique per user
Context: Brief says UNIQUE; Phase 3 says per user.
Decision: UNIQUE(user_id, idempotency_key).
Tradeoff: Key alone does not identify a booking.
