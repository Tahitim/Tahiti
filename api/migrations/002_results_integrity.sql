-- Phase 2 support: voter import provenance and result arithmetic enforced in the database.

CREATE TABLE voter_imports (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  region_id     uuid NOT NULL REFERENCES regions (id),
  imported_by   uuid REFERENCES users (id),
  source_name   text NOT NULL,
  row_count     integer NOT NULL CHECK (row_count >= 0),
  inserted_count integer NOT NULL CHECK (inserted_count >= 0),
  duplicate_count integer NOT NULL CHECK (duplicate_count >= 0),
  invalid_count integer NOT NULL CHECK (invalid_count >= 0),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX voter_imports_region_id_idx ON voter_imports (region_id);
CREATE INDEX voters_region_id_idx ON voters (region_id);
CREATE INDEX station_results_station_idx ON station_results (polling_station_id);

-- A result that has left 'draft' must account for every ballot: per-option votes plus
-- rejected ballots equal the reported total cast. Deferred so a result and its vote rows
-- can be written in one transaction.
CREATE FUNCTION station_result_totals_match() RETURNS trigger AS $$
DECLARE
  target_id uuid;
  result_row station_results;
  vote_total integer;
BEGIN
  IF TG_TABLE_NAME = 'station_results' THEN
    target_id := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    target_id := OLD.station_result_id;
  ELSE
    target_id := NEW.station_result_id;
  END IF;

  SELECT * INTO result_row FROM station_results WHERE id = target_id;
  IF NOT FOUND OR result_row.status = 'draft' THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(sum(votes), 0) INTO vote_total FROM station_result_votes
    WHERE station_result_id = result_row.id;
  IF vote_total + result_row.rejected <> result_row.cast_total THEN
    RAISE EXCEPTION 'result % does not balance: % votes + % rejected <> % cast',
      result_row.id, vote_total, result_row.rejected, result_row.cast_total;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER station_results_balance
  AFTER INSERT OR UPDATE ON station_results
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION station_result_totals_match();

CREATE CONSTRAINT TRIGGER station_result_votes_balance
  AFTER INSERT OR UPDATE OR DELETE ON station_result_votes
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION station_result_totals_match();
