# Election Management System — Architecture & Plan (national scale)

## 0. Scope decision up front

National-scale elections split into two very different products. Pick one before code:

- **A. Election administration (EMS)** — manage voter register, candidates, ballots, polling
  stations, results transmission from stations, tallying, publication, audit. Voting itself
  happens on paper at polling stations. **This is what most "national election management
  systems" are, and what I recommend.**
- **B. Internet voting** — citizens cast ballots online. This carries hard, largely unsolved
  security requirements (coercion resistance, verifiable secret ballot, client-device trust)
  and is rejected by most election authorities. If you want this, we should limit it to a
  narrow use case (e.g. diaspora voting) and be explicit about the threat model.

The plan below assumes **A**, with an optional verifiable-voting module later.

## 1. Roles

| Role | Capabilities |
|---|---|
| Super admin (commission) | Create election, freeze register, publish results, manage users |
| Regional/constituency officer | Manage polling stations, assign clerks, approve candidate nominations |
| Presiding officer / clerk | Submit station results (forms), upload scanned tally sheet |
| Candidate / party agent | Read-only view of own nomination status + station results |
| Observer / public | Read-only dashboards, published tallies, audit exports |
| Auditor | Append-only audit log access, no mutation rights |

## 2. Core domain model (Postgres)

```
elections(id, name, type, election_date, status[draft|nominations|frozen|open|tallying|published])
regions(id, parent_id, name, level[country|county|constituency|ward])   -- nested set / adjacency
polling_stations(id, region_id, code, name, registered_voter_count)
voters(id, national_id_hash, name, dob, region_id, polling_station_id, status)
candidates(id, election_id, region_id, party_id, name, position, nomination_status)
parties(id, name, symbol_url)
contests(id, election_id, position[president|governor|mp|...], region_id)
ballot_options(id, contest_id, candidate_id, ordinal)
station_results(id, contest_id, polling_station_id, submitted_by, submitted_at,
                registered, cast, rejected, status[draft|submitted|verified|rejected])
station_result_votes(station_result_id, ballot_option_id, votes)
result_attachments(id, station_result_id, file_url, sha256)     -- scanned tally form
audit_log(id, actor_id, action, entity, entity_id, before, after, at, ip)  -- append-only
```

Key invariants enforced in the DB, not just app code:
- `unique(contest_id, polling_station_id)` on `station_results` — one result per station per contest.
- `sum(station_result_votes.votes) + rejected <= cast <= registered` as a check/trigger.
- `voters.national_id_hash` unique — no duplicate registration.
- Results become immutable once `verified`; corrections are new rows with `supersedes_id`.

## 3. Architecture

```
[ Public results site (SSR, cached, CDN) ]
[ Admin/officer web app (React+TS) ]   [ Clerk mobile/PWA — offline capable ]
                    |  HTTPS + JWT/OIDC, MFA for staff
            [ API gateway / rate limit / WAF ]
                    |
          [ API server (Node + TS, Express/Fastify) ]
             |            |             |            |
      [ Postgres ]   [ Redis cache  [ Object store  [ Audit stream
      primary +       + queue ]      for scans ]     (append-only) ]
      read replicas
```

- **Read/write split:** result submission is low volume; public result reads are huge spikes.
  Public site reads from replicas + Redis + CDN with short TTL, never the primary.
- **Offline-first clerk app:** stations may lack connectivity. Submit-with-retry queue,
  signed payloads so late uploads are still attributable and tamper-evident.
- **Tally pipeline:** raw station results are the source of truth; aggregates per region are
  materialized views refreshed on verification, so tallies are reproducible from raw data.
- **Integrity:** every result submission is hashed and chained (hash of previous entry) so the
  published tally can be independently recomputed and any retro edit is detectable.

## 4. Security requirements (non-negotiable at this scale)

- MFA for all staff accounts; hardware keys for super admins.
- Least-privilege, region-scoped authorization checked server-side on every query.
- All mutations audited with actor, IP, before/after; audit store append-only.
- PII minimization: store `national_id` only as a salted hash; encrypt at rest.
- Signed, published result exports (CSV/JSON + signature) so third parties can verify tallies.
- Load-shedding + read-only mode for the public site, so a traffic spike can never affect
  result submission.
- Pen test and an independent audit of the tally code before any real election.

## 5. Phasing (my throughput, not human-team time)

| Phase | Content | Estimate |
|---|---|---|
| 1 | Repo scaffold, schema + migrations, auth/roles, region & station CRUD | 1 session |
| 2 | Voter register import/dedupe, candidate nominations workflow | 1 session |
| 3 | Result submission (incl. offline queue + attachments), verification workflow | 1 session |
| 4 | Tally aggregation, public results dashboard with caching | 1 session |
| 5 | Audit log/exports, signed publication, hardening, load test | 1–2 sessions |

External waits (not my time): infra/cloud provisioning, security review, and any legal
sign-off on the register data.

## 6. What I need from you

1. Confirm scope **A** (administration/tallying) vs **B** (online voting).
2. Stack: default is React + TypeScript, Node/Fastify + Postgres, deployed on one cloud
   (AWS/GCP/Azure) — happy to switch (e.g. Django/Rails) if you have an existing standard.
3. Repo: new repo (which org?) or an existing one.
4. Country/jurisdiction rules that shape the ballot: which positions, and are results
   aggregated by constituency/ward? This drives the contest model more than anything else.
