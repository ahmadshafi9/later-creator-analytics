# Creator Analytics API

**Read `CANDIDATE-INSTRUCTIONS.md` and this entire assignment fully before you start coding.**

## What you're building

Later Influence tracks creators that our customers work with and the posts those creators publish.

Account managers need to answer questions such as:

- Which creators in this list are actually performing well?
- How has engagement changed over the last six weeks?

Your task is to build an API that answers those questions using the dataset provided with the assignment.

The dataset has been collected from a platform API over several months. It contains the kinds of problems you would expect from real-world collected data: null values, unusual dates, deleted posts, duplicate records, and other inconsistencies.

**Do not modify the generated data files.** Your code needs to work with the data exactly as provided.

You do not need to find every data issue before starting. However, if your numbers look suspicious, inspect the underlying data and decide how the issue should be handled.

---

## Setup

Run:

```bash
node generate-data.mjs
```

This creates:

- `creators.json` — 300 creators
- `posts.json` — approximately 7,800 posts

The generator is deterministic, so everyone receives the same data.

### Before writing your design

Spend some time looking at the data first.

In particular, read through `posts.json`. Understanding the actual data before designing the API will save time later.

### Suggested approach for Level 1

For Level 1, you can use any HTTP library you are comfortable with and load both JSON files into memory when the server starts.

**You do not need a database until Level 2.**

---

# Data shape

After generating the files, the records will look similar to the following. The field names and meanings are important; the exact example values are not.

## Creator

```json
{
  "id": "cr_0001",
  "handle": "fashionofficial76",
  "display_name": "Fashionofficial",
  "platform": "tiktok",
  "niche": "fashion",
  "country": "DE",
  "follower_count": 5774,
  "verified": false,
  "created_at": "2022-04-11T00:00:00Z"
}
```

## Post

```json
{
  "post_id": "po_004465",
  "creator_id": "cr_0173",
  "platform": "youtube",
  "media_type": "image",
  "caption": "first impressions unboxing #finance",
  "published_at": "2026-07-28T07:09:00-08:00",
  "fetched_at": "2026-07-31T02:09:00Z",
  "likes": 1008,
  "comments": 13,
  "saves": 106,
  "shares": 41,
  "video_views": null,
  "follower_count_at_post": 14638,
  "deleted_at": null
}
```

Use `id` and `post_id` as identifiers.

**Handles are labels for humans. They are not guaranteed to be unique identifiers.**

---

# Definitions

Use these definitions exactly.

- **Post engagements** = `likes + comments + saves`
  (**do not include `shares`** — same numerator as engagement rate)
- **Post engagement rate** = `(likes + comments + saves) / follower_count_at_post`
- **Creator `totalEngagements`** = sum of post engagements over that creator's eligible posts
- **Creator engagement rate** = the mean of that creator's post engagement rates
- Engagement rate is a **ratio**, not a percentage.
- A **deleted post** is any post where `deleted_at` is non-null.
- Deleted posts must not count toward any totals, counts, or averages.

## Decisions you must make

There are several cases where the data does not give you one obvious answer. Choose a rule and document it.

You must decide what to do when:

- A metric field is `null`. Remember that unknown is not necessarily the same as zero.
- `follower_count_at_post` is `0` or `null`. The post engagement rate is undefined in this case. Decide whether to skip the post, exclude it from the mean, fall back to another value, or use another reasonable rule.
- A creator has no eligible posts. Decide whether rates/totals should be `0` or `null`.
- A metric contains a negative value. Decide whether to clamp it, exclude it, or keep it.

Document the choices you make.

---

# Level 1 — Core

Build a REST API with the following three endpoints.

Query parameters are optional unless specifically stated otherwise.

When multiple filters are provided, they must be combined using **AND**.

## `GET /creators`

Supported query parameters:

| Parameter | Behaviour |
|---|---|
| `platform` | `instagram` \| `tiktok` \| `youtube` |
| `minFollowers` | Integer. Inclusive lower bound for the creator's `follower_count` |
| `sort` | `handle` \| `followers` \| `engagementRate` \| `postCount` |
| `dir` | `asc` \| `desc`. Defaults to `asc` |
| `page`, `pageSize` | `page` defaults to `1`; `pageSize` defaults to `25` and is capped at `100` |

Each creator in the response must include:

- The creator information
- `postCount`
- `totalEngagements`
- `engagementRate` — using the creator engagement-rate definition above

The response must also include pagination information so a client can tell where it is in the result set.

For example, you may return:

- `page`
- `pageSize`
- `total`

or:

- `page`
- `pageSize`
- `totalPages`

The exact field names are up to you. Keep them consistent.

### Example response shape

This is illustrative only:

```json
{
  "data": [
    {
      "id": "cr_0001",
      "handle": "fashionofficial76",
      "platform": "tiktok",
      "followerCount": 5774,
      "postCount": 12,
      "totalEngagements": 4500,
      "engagementRate": 0.034
    }
  ],
  "page": 1,
  "pageSize": 25,
  "total": 300
}
```

---

## `GET /creators/:id`

Return one creator with the same summary statistics as `GET /creators`.

---

## `GET /creators/:id/posts`

Return that creator's posts.

Requirements:

- Results must be paginated.
- Results must be newest first.
- Sort `published_at` by its actual point in time, **not by string/lexicographical order**.

---

## Validation and error handling

Your API must validate its inputs.

Examples:

- An invalid `platform` must return **400**.
- A negative `page` must return **400**.
- `pageSize=banana` must return **400**.
- The 400 response should explain what was wrong.
- An unknown creator ID must return **404**.
- Invalid input must never result in a **500** response.

Your response bodies must **never contain**:

- `NaN`
- `Infinity`
- `undefined`

---

## Tests

Write tests for the engagement-rate calculation.

Your tests must cover awkward cases, including at least:

- A missing or zero denominator
- Null metrics
- A creator with no posts

The supplied dataset contains examples of each of these cases.

---

## What counts as Level 1 complete?

A single-file, in-memory implementation is completely acceptable for Level 1.

Level 1 is complete when:

- [ ] The server starts using a documented command, such as `npm start`
- [ ] All three endpoints return JSON
- [ ] Invalid queries return 400; unknown creator IDs return 404
- [ ] Engagement-rate tests cover the awkward cases listed above
- [ ] `README.md` explains how to run the project and which levels you completed

---

# Level 2 — Solid

For Level 2, move the data into **PostgreSQL** and perform the aggregation in SQL.

You can start PostgreSQL with:

```bash
docker run --name a1-pg -e POSTGRES_PASSWORD=dev -p 5432:5432 -d postgres:16
```

Using Docker only to run Postgres is fine. You do not need to package your own API in Docker.

If you cannot run PostgreSQL locally, say so in your `README.md`. In that case:

1. Finish Level 1 properly.
2. Describe the database schema and loader you would use.

## Level 2 requirements

### Database schema and loading

Create a database schema with:

- Real database types
- Appropriate constraints

Create a loader that imports the JSON data.

**Running the loader twice must not create duplicate records.**

### Database-side filtering and pagination

Filtering, sorting, and pagination for the Level 1 endpoints must happen in PostgreSQL.

Do **not** load the entire dataset into JavaScript and perform these operations there.

### Handle the actual data

The generated data contains issues that can significantly change your results.

Do not simply assume the data is clean.

The important thing is to identify problems, make deliberate decisions about them, and avoid confidently returning incorrect numbers.

Create a `DECISIONS.md` file that lists:

- The data problems you found
- What you decided to do about each problem

### What counts as Level 2 complete?

Level 2 is complete when:

- [ ] Data lives in PostgreSQL with a real schema and constraints
- [ ] The loader is idempotent
- [ ] Filter / sort / paginate for the Level 1 list endpoints run in SQL
- [ ] `DECISIONS.md` lists the data problems you found and how you handled them

A gap-filled timeseries and index/`EXPLAIN` work are Level 3 options — not required for Level 2.

---

# Level 3 — Depth

Only choose Level 3 items that you can implement properly.

**Two things done well are better than four things done halfway.**

## Glossary

| Term | Meaning here |
|---|---|
| **Cursor pagination** | The next page is identified using a token or last-seen `id`, rather than `page=2` |
| **N+1** | Do not execute one SQL query per post or per creator in a loop. Load a page using one or a small number of queries |
| **Cache invalidation** | Knowing when cached data is no longer correct and needs to be removed or refreshed |
| **Rate limiting** | Rejecting excessive requests from a client with **429** and a `Retry-After` header |

## Options

### Timeseries endpoint

Add:

`GET /creators/:id/timeseries?from=&to=&bucket=day|week`

This endpoint must return engagement grouped into day or week buckets between `from` and `to`.

**Important: include empty days.** Days with no posts must still appear in the response with zero engagement.

For example:

```json
{
  "date": "2026-06-12",
  "engagements": 0
}
```

Do not omit days with no posts. A chart with missing days is considered a bug.

Choose a timezone for bucketing and document it. **UTC is a reasonable default.**

### Add and verify an index

Add an index that meaningfully improves a query.

Use PostgreSQL `EXPLAIN ANALYZE` to show the query plan:

1. Before adding the index
2. After adding the index

Put both outputs in `DECISIONS.md`.

### Cursor pagination

Add cursor pagination to `GET /creators`, either alongside offset pagination or instead of it.

Then explain in `DECISIONS.md` what can go wrong with offset pagination when rows are inserted while a client is moving through multiple pages.

Give a concrete example of a row that could be:

- Missed entirely, or
- Returned twice.

### Avoid N+1 queries

`GET /creators/:id/posts` must not use an N+1 query pattern.

If your implementation makes one query per post or per creator, change it.

Show the query count:

- Before
- After

### Caching

Add caching with correct invalidation.

For anything you cache, you must be able to explain:

- What causes the cached result to become stale
- When it is removed or refreshed

A cache key that leaves out one of the filters is a **correctness bug**, not merely a performance problem.

### Ranking

Add:

`GET /creators/top?metric=engagementRate&limit=10`

Requirements:

- Use the requested metric.
- Document an explicit tie-break rule.
- Give a defensible answer to: **Should a creator with only two posts be able to reach the top of this ranking?**

### Rate limiting

Add per-client rate limiting.

Excess requests must return:

- HTTP **429**
- A `Retry-After` header

---

# Level 4 — Open

**Write the answers. Do not build the solution.**

Add approximately half a page to `README.md` answering both questions below.

## 1. Scaling the dataset

The current dataset contains 7,800 posts.

Imagine the system grows to:

- 100 million posts
- 2 million creators

Which endpoint would break first?

Explain specifically what would become the problem:

- The query
- The response size
- Memory
- Or **p99 latency** — the latency experienced by roughly the slowest 1% of requests under load

## 2. Precomputing creator engagement

Creator engagement rate is currently calculated every time a request is made.

What would you precompute?

Explain:

- How you would keep the precomputed value up to date
- What a user would notice while the value is stale

---

# What we're looking for

The goal is **correct numbers and deliberate decisions**.

The data contains situations where a reasonable engineer could calculate two different answers. We care much more that you:

1. Notice the issue.
2. Make a deliberate choice.
3. Document that choice.

A documented limitation is better than a silent incorrect result.

### Testing

We would rather see six tests that specifically cover the difficult cases than forty tests that only repeat happy-path checks.
