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

## Endpoints (Level 3)

### `GET /creators/:id/timeseries?from=&to=&bucket=day|week`

Engagement grouped into UTC buckets between `from` and `to` (`YYYY-MM-DD`).
**Every bucket in the range is present, including days with no posts
(`engagements: 0`)** — the gap-fill is done in SQL with `generate_series`.

- `from`/`to` are optional. If you leave them out, it uses the **last 30 days**
  (UTC). The response always echoes the `from`/`to` it actually used.
- `bucket` defaults to `day`; `week` is ISO (Monday-start).
- A range asking for more than **1000 buckets** is rejected with `400` (stops one
  request from returning a huge response). `404` if the id is unknown.

Response: `{ data: [{ date, engagements }], from, to, bucket }`.

### `GET /creators/top?metric=&limit=&minPosts=`

Ranking. `metric` ∈ `engagementRate` (default) \| `totalEngagements` \|
`postCount` \| `followers`; `limit` defaults to `10` (capped `100`). Tie-break:
metric desc, then `postCount` desc, then `id`.

`minPosts` (default `1`) **only applies to `engagementRate`** — that metric is an
average, so a two-post creator can top it on one lucky post. The absolute metrics
(followers, postCount, totalEngagements) ignore `minPosts`. Creators with no
computable `engagementRate` are excluded from that ranking. See DECISIONS.md (L3b).

### `GET /creators?cursor=…` (keyset pagination)

Passing `cursor` switches `/creators` into keyset mode, ordered by `id`. Start with
an empty cursor (`?cursor=`) and follow `nextCursor` until it is `null`. The
`platform` / `minFollowers` filters still apply; `sort`/`dir`/`page` do not (keyset
orders by the key it seeks on). Response: `{ data, pageSize, nextCursor }`. See
DECISIONS.md (L3c) for why this avoids the row-skip/duplicate bugs of `OFFSET`.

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

Each endpoint is **one SQL query, one round trip** — including `/posts` and
`/timeseries`, which return whether the creator exists in the same query as the
data, so an unknown creator (404), a creator with no posts (`200` + empty), and a
page past the end (`200` + empty) are all told apart without a second lookup.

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
- **Level 3 — Depth: four items, all in SQL and tested.**
  - *Index + `EXPLAIN ANALYZE`* — a partial composite index removes a Sort node
    from the posts query (before/after plans in DECISIONS.md L3a).
  - *Timeseries* — gap-filled day/week buckets, UTC (L3 endpoints above).
  - *Ranking* `/creators/top` — documented tie-break and small-sample rule (L3b).
  - *Cursor pagination* — keyset by id, with the offset-drift writeup (L3c).
- **Level 4 — Open: answered below.**

## Level 4 — written answers

### 1. Scaling to 100M posts and 2M creators

**`GET /creators` breaks first**, and the specific failure is **query time driving
p99 latency**, not response size or memory.

Each call to `/creators` runs the `stats` CTE, which `LEFT JOIN`s *every live post*
to its creator, groups by creator, and computes three aggregates — then filters,
sorts, and takes a page of 25. At 7.8K posts that is trivial. At 100M posts it is a
full aggregation over the whole posts table on every request: hundreds of millions
of rows scanned and hash-aggregated into 2M groups to return 25. No index on
`posts` helps, because the work is the aggregation itself, not row lookup. Sorting
by `engagementRate` — a *computed* column — cannot use an index at all, so the 2M
grouped rows are sorted in full before the `LIMIT`. Under concurrency the CPU and
memory for those hash-aggregates queue, and the slowest 1% of requests (p99) fall
off a cliff while the median may still look acceptable.

Response size and memory on the API side stay flat — it is always one page of 25 —
so they are not the bottleneck. The database-side aggregate is. The other endpoints
degrade more gracefully: `/creators/:id/posts` is already index-backed keyset-style
work over one creator, and the timeseries touches only one creator's rows in a date
range. It is the *fleet-wide aggregate per request* that does not survive the jump.

### 2. Precomputing creator engagement

I would precompute exactly the three per-creator figures the `stats` CTE derives —
`postCount`, `totalEngagements`, and `engagementRate` — into a `creator_stats`
table keyed by `creator_id`, so `/creators` becomes a filter/sort/paginate over
2M pre-aggregated rows (indexable, including on `engagementRate`) instead of an
aggregate over 100M posts. That directly removes the bottleneck from question 1.

**Keeping it current:** maintain the rollup incrementally. A post insert/update/
delete adjusts only its creator's row — cheap, since engagements is a running sum
and the rate is `sum(rate)/count(rate)` maintainable from two stored accumulators.
The honest tradeoff is that the rate is a mean of per-post rates (not a ratio of
sums), so it needs `rate_sum` and `rate_count` columns to update incrementally
rather than being recomputed. A periodic full refresh (or a trigger/CDC pipeline)
backstops drift.

**What a user notices while stale:** a creator's newest posts may not yet be
reflected — their `postCount` and rate lag by the refresh interval. That is
acceptable for an analytics view (account managers reason over weeks, not seconds)
as long as the staleness is bounded and, ideally, surfaced (e.g. an `as_of`
timestamp). The failure to avoid is a *silently* stale value that a user mistakes
for live — so the contract should state the freshness window rather than imply
real-time.

## Continuous integration

`.github/workflows/ci.yml` runs on every push to `main` and every pull request:

1. `npm ci` against the committed lockfile,
2. `npm run typecheck` (strict `tsc`),
3. `npm run db:load` **twice** against a Postgres service container, failing the
   build if the second load changes the row count (idempotency is enforced, not
   just claimed),
4. `npm test`.

The integration tests skip locally when no database is reachable; CI provides a
real Postgres, so the SQL path is always exercised there. Node is pinned to 20
(`.nvmrc`, `engines`).

**Deployment (CD) is intentionally not included** — there is no target environment
for this exercise, so a deploy pipeline would be dead weight. If one were needed,
the shape is small: build/push a container that runs `npm start`, run
`npm run db:load` as a release step against the managed database, and gate the
promotion on this same CI job.

## Project layout

```
src/
  types.ts      JSON record shapes
  stats.ts      engagement rules in TypeScript (unit-tested reference)
  data.ts       dedupePosts (dedupe + sticky-delete), shared with the loader
  schemas.ts    Zod query validation
  schema.sql    Postgres schema: types + constraints + indexes
  db.ts         pg connection pool
  load.ts       idempotent loader (schema + upsert), reused by the DB tests
  repo.ts       the SQL behind the endpoints — filter/sort/paginate/aggregate
  app.ts        Fastify routes, error handler, timeseries range resolution
  server.ts     entrypoint
  stats.test.ts unit tests for the engagement rules (no DB)
  api.test.ts   endpoint tests against Postgres (skip if unreachable)
creators.json, posts.json, generate-data.mjs   dataset + generator
DECISIONS.md    data problems found and how they were handled
AI-NOTES.md     which AI tools were used and where the AI was wrong
```
