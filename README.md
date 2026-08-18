# Election Management System

Election **administration and tallying** platform for a national-scale election: manages the
voter register, candidate nominations, polling stations, result submission from stations,
tallying, publication, and an append-only audit trail. Voting itself happens on paper at
polling stations — this system does not implement internet voting.

See `docs/architecture.md` for the full design and phase plan.

## Status

Phase 1 (foundation) is implemented:

- Core Postgres schema with result-integrity constraints enforced in the database
- Password auth with JWT sessions and six roles (`super_admin`, `regional_officer`,
  `presiding_officer`, `party_agent`, `observer`, `auditor`)
- Region-scoped authorization: officers only see and modify their own region subtree
- Region and polling-station endpoints
- Hash-chained, append-only audit log with a verification endpoint
- Admin web UI: sign in, view regions/stations in scope, create polling stations

Not yet implemented: voter register import/dedupe, nominations workflow, station result
submission (incl. offline queue), tally aggregation, public results site.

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
officer), `clerk@example.org` (presiding officer), `auditor@example.org` (auditor).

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
  registration via a unique index.
