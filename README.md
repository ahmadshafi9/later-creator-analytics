# Creator Analytics API

A REST API over the Later Influence creator/post dataset. It answers questions
account managers ask — which creators perform well, and how a creator's posts
look over time — computing engagement figures from data that contains real-world
mess (nulls, duplicates, deleted posts, orphaned references, mixed-offset dates).

## Requirements

- Node.js 20+
- npm
- Docker (to run Postgres for Level 2)

## Setup

```bash
npm install
```

The dataset (`creators.json`, `posts.json`) is already generated and committed.
To regenerate it (deterministic — everyone gets the same data):

```bash
node generate-data.mjs
```

### Database (Level 2)

Start Postgres and load the data:

```bash
docker run --name a1-pg -e POSTGRES_PASSWORD=dev -p 5432:5432 -d postgres:16
npm run db:load          # creates the schema and imports the JSON — safe to re-run
```

The connection string defaults to `postgres://postgres:dev@localhost:5432/postgres`;
override it with the `DATABASE_URL` environment variable.

## Running

```bash
npm run db:load    # create schema + import JSON into Postgres (idempotent)
npm start          # starts the server on http://localhost:3000 (override with PORT)
npm test           # runs the vitest suite (DB tests skip if Postgres is unreachable)
npm run typecheck  # tsc --noEmit — strict type check (see AI-NOTES.md for why this matters)
npm run dev        # start with reload on change
```

The server reads and aggregates from Postgres; every filter, sort, aggregate and
page is computed in SQL (`src/repo.ts`). `npm run db:load` must have been run
against a live Postgres first.

## Endpoints (Level 1)

### `GET /creators`

Filters combine with AND. Each row includes the creator plus `postCount`,
`totalEngagements`, and `engagementRate`.

| Parameter | Behaviour |
|---|---|
| `platform` | `instagram` \| `tiktok` \| `youtube` |
| `minFollowers` | integer, inclusive lower bound on `follower_count` |
| `sort` | `handle` \| `followers` \| `engagementRate` \| `postCount` (default `handle`) |
| `dir` | `asc` \| `desc` (default `asc`) |
| `page` | integer ≥ 1 (default `1`) |
| `pageSize` | integer ≥ 1, capped at `100` (default `25`) |

Response: `{ data, page, pageSize, total, totalPages }`.

### `GET /creators/:id`

One creator with the same summary stats. `404` if the id is unknown.

### `GET /creators/:id/posts`

That creator's live posts, newest first (sorted by actual instant, not string
order), paginated with `page` / `pageSize`. `404` if the id is unknown.

### Validation

Invalid input returns `400` with a body explaining what was wrong; unknown
creator ids return `404`. Response bodies never contain `NaN`, `Infinity`, or
`undefined`.

## How the numbers are computed

All engagement rules live in `src/stats.ts`. The non-obvious decisions (null vs.
zero, undefined denominators, no-eligible-posts, negative metrics) are recorded
in [`DECISIONS.md`](./DECISIONS.md). In short:

- **Engagements** = `likes + comments + saves` (never `shares`), summing only the
  fields that are present — a post with one missing metric still contributes what
  is known, so `totalEngagements` is a floor, not a guess.
- **Engagement rate** per post needs a complete numerator and a follower count
  that is known and `> 0`; otherwise it is `null`, never `NaN`/`Infinity`.
- **Creator engagement rate** is the mean of its eligible post rates, or `null`
  when no post is eligible. `postCount`/`totalEngagements` are still reported
  normally in that case (a count of nothing is `0`; an average of nothing is not).

The same rules are expressed twice — once in TypeScript (`src/stats.ts`, used by
the unit tests) and once in SQL (`src/repo.ts`, used by the endpoints). A parity
check across all 300 creators confirms the two agree exactly on `postCount`,
`totalEngagements`, and `engagementRate`.

Data cleanup happens once at load (`src/load.ts`, sharing `dedupePosts` with
`src/data.ts`): duplicate `post_id`s collapse to the latest `fetched_at`
(deletion is sticky), posts whose `creator_id` references no known creator are
quarantined before insert so the foreign key never trips, and deleted posts are
kept as rows but excluded from every aggregate at query time
(`WHERE deleted_at IS NULL`). Running the loader twice produces no duplicates —
every row upserts on its primary key.

## Levels completed

- **Level 1 — Core: complete.** All three endpoints, validation/error handling,
  and engagement-rate tests covering the awkward cases (missing/zero denominator,
  null metrics, creator with no posts). Verified live against the real dataset.
- **Level 2 — Solid: complete.** Data lives in Postgres behind a real schema
  (types, `PRIMARY KEY`, `FOREIGN KEY`, `CHECK`, `NOT NULL`). The loader is
  idempotent (`ON CONFLICT ... DO UPDATE`). All filtering, sorting, pagination,
  and aggregation for the Level 1 endpoints run in SQL — the full dataset is
  never pulled into JavaScript to be sliced. Verified: loader run twice yields
  identical row counts, and SQL vs. in-memory parity holds for all 300 creators.
- **Level 3 / Level 4: not started.**

## Project layout

```
src/
  types.ts      JSON record shapes
  stats.ts      D1/D2/D3 engagement rules in TypeScript (unit-tested)
  data.ts       in-memory load + dedupePosts (shared with the DB loader)
  schemas.ts    Zod query validation
  schema.sql    Postgres schema: types + constraints + index
  db.ts         pg connection pool
  load.ts       idempotent loader (schema + upsert), reused by the DB tests
  repo.ts       the SQL behind the endpoints — filter/sort/paginate/aggregate
  app.ts        Fastify routes + error handler
  server.ts     entrypoint
  stats.test.ts unit tests for the engagement rules (no DB)
  api.test.ts   endpoint tests against Postgres (skip if unreachable)
creators.json, posts.json, generate-data.mjs   dataset + generator
DECISIONS.md    data problems found and how they were handled
AI-NOTES.md     which AI tools were used and where the AI was wrong
```
