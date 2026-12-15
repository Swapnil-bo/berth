DROP TRIGGER audit_log_no_truncate ON audit_log;
DROP TRIGGER audit_log_no_change ON audit_log;
DROP FUNCTION audit_log_append_only();
DROP INDEX audit_log_entity_type_entity_id_id_idx;
ALTER TABLE audit_log RENAME COLUMN entity_type TO entity;
ALTER TABLE audit_log ALTER COLUMN actor DROP NOT NULL;
ALTER TABLE audit_log ALTER COLUMN actor TYPE uuid USING (
  CASE WHEN actor ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       THEN actor::uuid END);
ALTER TABLE audit_log RENAME COLUMN actor TO actor_id;

DROP INDEX waitlist_one_waiting;
ALTER TABLE waitlist
  DROP CONSTRAINT waitlist_check1,
  DROP CONSTRAINT waitlist_trip_id_to_seq_fkey,
  DROP CONSTRAINT waitlist_trip_id_from_seq_fkey,
  DROP COLUMN resolved_at,
  DROP COLUMN created_at,
  DROP COLUMN preferred_quota;
