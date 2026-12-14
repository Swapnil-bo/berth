# Mock payments
Context: No real payment provider.
Decision: In-process signed webhook; secret derived from JWT_SECRET.
Tradeoff: No payments table, so no charge deduplication or refunds.
