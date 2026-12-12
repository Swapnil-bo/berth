# Per-trip seat table
Context: Locking global seat rows would serialize unrelated trips.
Decision: trip_seats(trip_id, seat_id, quota) is the lock and FK target.
Tradeoff: Extra rows per trip.
