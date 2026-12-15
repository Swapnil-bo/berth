# Append-only audit log
Context: Audit rows must not be altered, and tests used to wipe tables.
Decision: Row trigger blocks UPDATE and DELETE, statement trigger blocks TRUNCATE. Tests reset by dropping the schema, which fires no triggers.
Tradeoff: A superuser can disable the trigger; production would also revoke UPDATE and DELETE from the app role.
