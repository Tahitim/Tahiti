# Election Management System

Election **administration and tallying** platform for a national-scale election: manages the
voter register, candidate nominations, polling stations, result submission from stations,
tallying, publication, and an append-only audit trail. Voting itself happens on paper at
polling stations — this system does not implement internet voting.

See `docs/architecture.md` for the full design and phase plan.

## Status

Phases 1–2 are implemented.

Phase 1 (foundation):

- Core Postgres schema with result-integrity constraints enforced in the database
- Password auth with JWT sessions and six roles (`super_admin`, `regional_officer`,
  `presiding_officer`, `party_agent`, `observer`, `auditor`)
- Region-scoped authorization: officers only see and modify their own region subtree
- Region and polling-station endpoints
- Hash-chained, append-only audit log with a verification endpoint
- Admin web UI: sign in, view regions/stations in scope, create polling stations

Phase 2 (register, nominations, results):

- Voter register CSV import (`national_id,full_name,date_of_birth,station_code`) with peppered
  hashing, national de-duplication, per-row error reporting and import provenance
- Election lifecycle (`draft → nominations → frozen → open → tallying → published`), contests,
  parties and candidate nominations; approval places a candidate on the ballot
- Station result submission with per-ballot-option votes, officer verification (an officer
  cannot verify their own submission) and corrections as superseding rows
- Tally aggregation per contest with turnout, rejected ballots and stations-reporting counts
- Admin UI tabs for the voter register, nominations and results/tallies

Not yet implemented: offline result queue for stations, public results site.

## API

| Endpoint | Purpose |
| --- | --- |
| `POST /voters/import`, `GET /voters/summary`, `GET /voters/imports` | register upload and aggregates |
| `GET/POST /elections`, `POST /elections/:id/status` | election lifecycle |
| `GET/POST /contests`, `GET/POST /parties` | ballot structure |
| `GET/POST /candidates`, `POST /candidates/:id/decision` | nominations |
| `GET/POST /results`, `POST /results/:id/verify` | station results |
| `GET /tallies/:contestId` | contest tally |
| `GET /audit`, `GET /audit/verify` | audit trail |

## Local setup

```bash
cp .env.example .env      # then set JWT_SECRET and NATIONAL_ID_PEPPER
docker compose up -d      # Postgres 16 on :5432
npm install
npm run migrate
npm run seed              # dev users, password: devpassword
npm run dev               # API on :4000
npm run dev:web           # admin UI on :5173 (proxies /api to :4000)
```

Seeded dev accounts: `admin@example.org` (super admin), `officer@example.org` (regional
officer), `clerk@example.org` (presiding officer), `agent@example.org` (party agent),
`auditor@example.org` (auditor). The seed also creates an open election with two stations and a
two-candidate ballot so result entry can be tried immediately.

## Checks

```bash
npm test         # vitest, requires a running Postgres
npm run lint
npm run typecheck
```

## Integrity properties

- One live result per polling station per contest (partial unique index); corrections insert a
  new row referencing `supersedes_id` instead of overwriting.
- `cast_total <= registered` and `rejected <= cast_total` are DB check constraints, so a bad
  tally cannot be stored even if application code is bypassed.
- `audit_log` rejects UPDATE and DELETE via rules, and each entry hashes the previous entry, so
  removal or modification of history is detectable with `GET /audit/verify`.
- National IDs are stored only as an HMAC (peppered) hash, which still prevents duplicate voter
  registration via a unique index. The register is never exposed row-by-row over the API.
- Per-option votes plus rejected ballots must equal the reported total cast for any result that
  has left `draft`, enforced by a deferred constraint trigger.
- Only verified results that nothing has superseded feed a tally, so a correction replaces the
  figure it supersedes rather than adding to it.
