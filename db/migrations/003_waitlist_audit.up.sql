-- Waitlist: add what 001 lacks. position, status and the (trip_id, position) index already exist.
ALTER TABLE waitlist
  ADD COLUMN preferred_quota quota,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN resolved_at timestamptz,
  ADD FOREIGN KEY (trip_id, from_seq) REFERENCES trip_stops (trip_id, seq),
  ADD FOREIGN KEY (trip_id, to_seq) REFERENCES trip_stops (trip_id, seq),
  ADD CHECK (status <> 'PROMOTED' OR booking_id IS NOT NULL);
-- One live place in the queue per user and span.
CREATE UNIQUE INDEX waitlist_one_waiting
  ON waitlist (user_id, trip_id, from_seq, to_seq) WHERE status = 'WAITING';

-- Audit log: the actor can also be a system process, and "entity" is renamed.
ALTER TABLE audit_log ALTER COLUMN actor_id TYPE text USING actor_id::text;
ALTER TABLE audit_log RENAME COLUMN actor_id TO actor;
ALTER TABLE audit_log ALTER COLUMN actor SET NOT NULL;
ALTER TABLE audit_log RENAME COLUMN entity TO entity_type;
CREATE INDEX ON audit_log (entity_type, entity_id, id);

-- Append-only. Blocks UPDATE, DELETE and TRUNCATE, even for the table owner.
-- A superuser can still disable the trigger, so this stops mistakes, not a DBA.
CREATE FUNCTION audit_log_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only (% blocked)', TG_OP USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER audit_log_no_change BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_append_only();
