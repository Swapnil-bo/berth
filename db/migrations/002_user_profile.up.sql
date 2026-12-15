-- Quota eligibility needs these. Existing users stay NULL and are general-only.
CREATE TYPE gender AS ENUM ('female', 'male', 'other');
ALTER TABLE users
  ADD COLUMN gender gender,
  ADD COLUMN date_of_birth date CHECK (date_of_birth >= DATE '1900-01-01');
