# Emails after commit
Context: A failed or slow email must never affect a booking.
Decision: Emails are queued in an Effects list and flushed by the transaction owner after COMMIT and after releasing its connection. Failures are logged. Flush is awaited, so tests are deterministic.
Tradeoff: Email latency is in the request path, and a crash between commit and send loses the email. A transactional outbox is the upgrade, out of scope here.
