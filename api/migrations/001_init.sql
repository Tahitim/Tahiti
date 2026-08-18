-- Core election administration schema.
-- Invariants that protect result integrity are enforced here, not only in application code.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TYPE region_level AS ENUM ('country', 'county', 'constituency', 'ward');

CREATE TABLE regions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id   uuid REFERENCES regions (id),
  level       region_level NOT NULL,
  code        text NOT NULL UNIQUE,
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX regions_parent_id_idx ON regions (parent_id);

CREATE TABLE polling_stations (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  region_id              uuid NOT NULL REFERENCES regions (id),
  code                   text NOT NULL UNIQUE,
  name                   text NOT NULL,
  registered_voter_count integer NOT NULL DEFAULT 0 CHECK (registered_voter_count >= 0),
  created_at             timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX polling_stations_region_id_idx ON polling_stations (region_id);

CREATE TYPE user_role AS ENUM (
  'super_admin',
  'regional_officer',
  'presiding_officer',
  'party_agent',
  'observer',
  'auditor'
);

-- Staff/stakeholder accounts. `region_id` scopes what a non-super-admin may read or write.
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  full_name     text NOT NULL,
  role          user_role NOT NULL,
  region_id     uuid REFERENCES regions (id),
  mfa_secret    text,
  disabled_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- National roles are unscoped; officers and clerks must be tied to a region.
  CONSTRAINT users_region_required CHECK (
    role IN ('super_admin', 'observer', 'auditor') OR region_id IS NOT NULL
  )
);

CREATE TYPE election_status AS ENUM ('draft', 'nominations', 'frozen', 'open', 'tallying', 'published');

CREATE TABLE elections (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  election_date date NOT NULL,
  status        election_status NOT NULL DEFAULT 'draft',
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE parties (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL UNIQUE,
  symbol_url text
);

-- A contest is one position decided within one region (e.g. "MP for constituency X").
CREATE TABLE contests (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  election_id uuid NOT NULL REFERENCES elections (id) ON DELETE CASCADE,
  region_id   uuid NOT NULL REFERENCES regions (id),
  position    text NOT NULL,
  UNIQUE (election_id, region_id, position)
);

CREATE TYPE nomination_status AS ENUM ('pending', 'approved', 'rejected', 'withdrawn');

CREATE TABLE candidates (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contest_id        uuid NOT NULL REFERENCES contests (id) ON DELETE CASCADE,
  party_id          uuid REFERENCES parties (id),
  full_name         text NOT NULL,
  nomination_status nomination_status NOT NULL DEFAULT 'pending',
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX candidates_contest_id_idx ON candidates (contest_id);

CREATE TABLE ballot_options (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contest_id   uuid NOT NULL REFERENCES contests (id) ON DELETE CASCADE,
  candidate_id uuid NOT NULL REFERENCES candidates (id) ON DELETE CASCADE,
  ordinal      integer NOT NULL,
  UNIQUE (contest_id, ordinal),
  UNIQUE (contest_id, candidate_id)
);

CREATE TYPE voter_status AS ENUM ('pending', 'active', 'suspended', 'deceased');

-- national_id is never stored in the clear; only a peppered hash, which also gives us
-- duplicate-registration detection without holding the raw identifier.
CREATE TABLE voters (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  national_id_hash  text NOT NULL UNIQUE,
  full_name         text NOT NULL,
  date_of_birth     date NOT NULL,
  region_id         uuid NOT NULL REFERENCES regions (id),
  polling_station_id uuid REFERENCES polling_stations (id),
  status            voter_status NOT NULL DEFAULT 'pending',
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX voters_polling_station_id_idx ON voters (polling_station_id);

CREATE TYPE result_status AS ENUM ('draft', 'submitted', 'verified', 'rejected');

CREATE TABLE station_results (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contest_id        uuid NOT NULL REFERENCES contests (id) ON DELETE CASCADE,
  polling_station_id uuid NOT NULL REFERENCES polling_stations (id),
  supersedes_id     uuid REFERENCES station_results (id),
  status            result_status NOT NULL DEFAULT 'draft',
  registered        integer NOT NULL CHECK (registered >= 0),
  cast_total        integer NOT NULL CHECK (cast_total >= 0),
  rejected          integer NOT NULL DEFAULT 0 CHECK (rejected >= 0),
  submitted_by      uuid REFERENCES users (id),
  submitted_at      timestamptz,
  verified_by       uuid REFERENCES users (id),
  verified_at       timestamptz,
  CONSTRAINT station_results_turnout CHECK (cast_total <= registered),
  CONSTRAINT station_results_rejected CHECK (rejected <= cast_total)
);

-- One live result per station per contest; corrections supersede rather than overwrite.
CREATE UNIQUE INDEX station_results_current_idx
  ON station_results (contest_id, polling_station_id)
  WHERE status <> 'rejected' AND supersedes_id IS NULL;

CREATE TABLE station_result_votes (
  station_result_id uuid NOT NULL REFERENCES station_results (id) ON DELETE CASCADE,
  ballot_option_id  uuid NOT NULL REFERENCES ballot_options (id),
  votes             integer NOT NULL CHECK (votes >= 0),
  PRIMARY KEY (station_result_id, ballot_option_id)
);

CREATE TABLE result_attachments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_result_id uuid NOT NULL REFERENCES station_results (id) ON DELETE CASCADE,
  file_url          text NOT NULL,
  sha256            text NOT NULL,
  uploaded_at       timestamptz NOT NULL DEFAULT now()
);

-- Append-only audit trail. Each row chains to the previous one so a retroactive edit or
-- deletion is detectable by recomputing the chain.
CREATE TABLE audit_log (
  id          bigserial PRIMARY KEY,
  actor_id    uuid REFERENCES users (id),
  action      text NOT NULL,
  entity      text NOT NULL,
  entity_id   text,
  before      jsonb,
  after       jsonb,
  ip          inet,
  at          timestamptz NOT NULL DEFAULT now(),
  prev_hash   text,
  entry_hash  text NOT NULL
);

CREATE INDEX audit_log_entity_idx ON audit_log (entity, entity_id);

CREATE RULE audit_log_no_update AS ON UPDATE TO audit_log DO INSTEAD NOTHING;
CREATE RULE audit_log_no_delete AS ON DELETE TO audit_log DO INSTEAD NOTHING;
