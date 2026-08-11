# Creator Analytics API

A REST API over the Later Influence creator/post dataset. It answers questions
account managers ask — which creators perform well, and how a creator's posts
look over time — computing engagement figures from data that contains real-world
mess (nulls, duplicates, deleted posts, orphaned references, mixed-offset dates).

## Requirements

- Node.js 20+
- npm

## Setup

```bash
npm install
```

The dataset (`creators.json`, `posts.json`) is already generated and committed.
To regenerate it (deterministic — everyone gets the same data):

```bash
node generate-data.mjs
```

## Running

```bash
npm start          # starts the server on http://localhost:3000 (override with PORT)
npm test           # runs the vitest suite
npm run typecheck  # tsc --noEmit — strict type check (see AI-NOTES.md for why this matters)
npm run dev        # start with reload on change
```

The server loads both JSON files into memory at startup and computes creator
stats once; the dataset is immutable at runtime.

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

Data cleanup (`src/data.ts`) happens once at load: duplicate `post_id`s collapse
to the latest `fetched_at` (deletion is sticky), deleted posts are excluded from
every aggregate, and posts whose `creator_id` references no known creator are
quarantined and reported at startup.

## Levels completed

- **Level 1 — Core: complete.** All three endpoints, validation/error handling,
  and engagement-rate tests covering the awkward cases (missing/zero denominator,
  null metrics, creator with no posts). Verified live against the real dataset.
- **Level 2 — Solid: not started.** The load-time normalisation in `src/data.ts`
  (dedupe, exclude deleted, reject orphans) is deliberately written to mirror what
  the SQL layer will do — dedupe becomes `ON CONFLICT`, the deleted/orphan filters
  become a `WHERE` — so porting it is translation, not redesign.
- **Level 3 / Level 4: not started.**

## Project layout

```
src/
  types.ts      JSON record shapes
  stats.ts      D1/D2/D3 engagement rules — the only file that knows the rules
  data.ts       load, dedupe, drop deleted, quarantine orphans
  schemas.ts    Zod query validation
  app.ts        Fastify routes + error handler
  server.ts     entrypoint
  stats.test.ts unit tests for the engagement rules
  api.test.ts   endpoint tests against the real dataset
creators.json, posts.json, generate-data.mjs   dataset + generator
DECISIONS.md    data problems found and how they were handled
AI-NOTES.md     which AI tools were used and where the AI was wrong
```
