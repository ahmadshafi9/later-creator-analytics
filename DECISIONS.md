# Decisions

## D1 — A metric field is `null`

**Chosen:** `null` means the platform did not return the field, not that the value
is zero. The post's engagements are summed from whichever of `likes`, `comments`
and `saves` are present, and the post is excluded from the engagement-rate mean.

`totalEngagements` is therefore a **floor**: known engagement, not true engagement.

**Alternative considered:** treat the whole post as ineligible and drop it from
every aggregate.

**Why rejected:** it discards measurements that are definitely real. One affected
post (`po_004704`) has 880 comments, 1,503 saves and 301,044 video views, with
only `likes` missing. Excluding it loses 2,383 confirmed engagements to avoid
understating a single unknown field.

**Evidence that `null` is not zero:** the source data represents zero explicitly
where it occurs — `comments = 0` on 25 posts, `saves = 0` on 11, `shares = 0` on
59. `likes = 0` never appears at all. A feed that can express zero and instead
sends `null` is signalling a missing field. All 61 posts with `likes = null` also
have `saves > 0` and `shares > 0`, so they are not posts nobody engaged with.

---

## D2 — `follower_count_at_post` is `0` or `null`

**Chosen:** the post is excluded from the engagement-rate mean in both cases. It
still contributes to `postCount` and `totalEngagements`, since those do not
require a denominator.

The two states are genuinely different — `null` is unknown, `0` is known to be
zero — but for a ratio both produce the same result: no rate can be computed.
They are recorded distinctly in the database and treated identically on read.

**Alternative considered:** for `follower_count_at_post = 0`, record a rate of
`0` by convention, on the grounds that the value is known rather than missing.

**Why rejected:** `engagements / 0` is undefined and tends toward infinity, not
zero. Zero is the correct answer for the opposite case — a large audience with no
engagement. Writing `0` assigns the worst possible score to what is arguably the
strongest ratio in the dataset. Concretely, `cr_0149` has 27 live posts and 611
real engagements, every one at a zero denominator; under that convention it would
rank last of 300 creators on `sort=engagementRate`.

**Alternative considered:** fall back to the creator's current `follower_count`.

**Why rejected:** it mixes a present-day audience size into a historical rate,
and it does not work on this data anyway. `cr_0093`'s current follower count is
also `null`, and the three zero-follower creators are still zero.

---

## D3 — A creator has no eligible posts

**Chosen:** `postCount` and `totalEngagements` are `0`; `engagementRate` is
`null`.

A count of nothing is genuinely zero. An average of nothing is undefined. `null`
is valid JSON and is not one of the banned values (`NaN`, `Infinity`,
`undefined`).

**Alternative considered:** return `0` for all three so every field is numeric
and clients never have to null-check.

**Why rejected:** `0` is a measurement, and no measurement was taken. It also
collapses two different situations a user needs to distinguish: a creator whose
posts genuinely underperform, and a creator with nothing to measure.

**Interaction with D2 — this is the case that matters most.** Because D2 excludes
zero- and null-denominator posts from the mean, four creators end up with no
eligible posts at all:

| Creator | Situation |
|---|---|
| `cr_0300` | No posts in the dataset |
| `cr_0018` | 10 live posts, all at a zero denominator |
| `cr_0149` | 27 live posts, all at a zero denominator |
| `cr_0272` | 12 live posts, all at a zero denominator |
| `cr_0093` | 34 live posts, all at a null denominator |

Had this rule returned `0`, those creators would receive an engagement rate of
`0` regardless of D2 — reintroducing exactly the outcome D2 exists to prevent.
The two rules only hold together if this one returns `null`.

**Consequence in SQL:** Postgres sorts `NULL` first under `ORDER BY ... DESC` by
default, so a naive ranking query returns the four unmeasurable creators as the
top performers. Both sort directions specify `NULLS LAST` explicitly.

---

## D4 — A metric contains a negative value

**Chosen:** a negative metric is treated as unknown — not a measurement — exactly
like `null` under D1. It contributes `0` to the post's engagement sum, and because
the numerator is then incomplete the post is excluded from the engagement-rate
mean. The post's other, valid metrics are still counted.

**Evidence:** 9 posts carry a negative `likes` value; no other metric is ever
negative. Each sits on a post with genuine engagement elsewhere — `po_001915` has
`likes = -267` alongside `comments = 415` and `saves = 808`. They read as bad
upstream corrections applied to real posts, not as real counts.

**Alternative considered:** clamp the negative to `0`.

**Why rejected:** clamping and excluding both add `0` to the sum, but they differ
for the rate. Clamping makes the numerator look *complete*, so a rate would be
computed from a count we know is missing its real `likes`, understating it.
Treating the negative as unknown keeps the rate honest (`null`) and collapses to a
single rule shared with D1 — one `isUsableMetric` predicate (`value >= 0`, false
for both `null` and negatives) governs both cases.

**Alternative considered:** keep the negative value as-is.

**Why rejected:** a negative engagement count is not meaningful and would pull
`totalEngagements` below the real, observed engagement on the post.

---

## What I initially got wrong

My first rule for `follower_count_at_post = 0` was to record an engagement rate
of `0`, reasoning that a known-zero denominator was different in kind from a
missing one and should produce a number rather than an exclusion.

Checking the affected rows showed the rule was backwards. The three zero-follower
creators have 198, 611 and 364 real engagements respectively. A rate of `0` would
have placed all three at the bottom of every ranking while their actual
engagement-to-audience ratio is the highest in the dataset. The distinction
between "unknown" and "known to be zero" is real, but it does not change the fact
that neither yields a computable ratio.

I changed the rule to exclude both cases from the mean, which then forced the
`null` outcome in D3 for consistency.

---

# Level 2 — storage and query decisions

The engagement rules above are unchanged. These decisions concern moving the data
into Postgres and computing the endpoints in SQL.

## D5 — Deleted posts are stored, not dropped at load

**Chosen:** deleted posts (43) are loaded with `deleted_at` set and excluded from
every aggregate at read time (`WHERE deleted_at IS NULL`).

**Alternative considered:** filter them out during load so the table holds only
live posts.

**Why rejected:** the table should reflect what the source contains. Keeping the
deleted rows preserves auditability — "why is this post missing from totals?" is
answerable from the database — while one predicate per query enforces the
definition that deleted posts count toward nothing.

## D6 — Orphan posts are quarantined before insert

**Chosen:** posts whose `creator_id` matches no creator (5) are dropped by the
loader and reported, never inserted. A foreign key
(`posts.creator_id REFERENCES creators(id)`) guarantees the invariant.

**Why:** an orphan post cannot be attributed to a creator; inserting it would
either violate the FK or silently distort per-creator results. Reporting the
count at load keeps the drop visible rather than silent.

## D7 — Metric columns allow nulls and negatives (no `CHECK`)

**Chosen:** `likes`, `comments`, `saves`, `shares`, `video_views`,
`follower_count(_at_post)` are plain nullable integers with no `>= 0` constraint.

**Why:** the data legitimately contains `null` (unknown) and negative values (D4).
A non-negative `CHECK` would reject the load. The storage layer holds the data
faithfully; D1/D4 decide how to read it.

## D8 — Dedup at load, idempotency via `ON CONFLICT`

**Chosen:** duplicate `post_id`s are collapsed before insert using the same
`dedupePosts` rule as Level 1 (latest `fetched_at` wins, deletion sticky), so the
table holds one row per `post_id`. Re-running the loader upserts on the primary
key (`ON CONFLICT (post_id) DO UPDATE`), so a second run changes no row counts —
verified: `300 creators / 7761 posts` on both runs.

**Alternative considered:** insert every snapshot and dedup in each query.

**Why rejected:** that pushes the "latest snapshot + sticky delete" logic into a
window function on every read. Doing it once at load keeps the query SQL simple
and the rule in a single place.

## D9 — Timestamps as `timestamptz` (UTC on read)

**Chosen:** `published_at`, `fetched_at`, `created_at` are `timestamptz`.
`published_at` carries mixed offsets in the source (`-08:00`, `+09:00`, `Z`);
`timestamptz` stores the instant, so `ORDER BY published_at` is chronological, not
lexicographical.

**Consequence:** responses serialise timestamps in UTC (`...Z`) rather than the
original local offset. Same instant, different representation — noted here in case
the original string is expected.

## D10 — Aggregation and paging run in SQL, with a parity check

**Chosen:** `postCount` / `totalEngagements` / `engagementRate` and all
filter/sort/paginate happen in one SQL query per endpoint (`src/repo.ts`); the
full dataset is never pulled into JavaScript to be sliced.

**Verification:** the rules now exist twice — TypeScript (`stats.ts`, unit-tested)
and SQL (the `stats` CTE). A one-off parity check across all 300 creators
confirmed the two agree exactly (0 mismatches on all three figures). Sorting uses
`NULLS LAST` in both directions with `id` as tiebreak (see D3), matching Level 1
and keeping paging deterministic since handles are not unique.

---

# Level 3 — depth

## L3a — Index: verified with `EXPLAIN ANALYZE`

`GET /creators/:id/posts` filters by `creator_id`, keeps only live rows, and
orders by `published_at DESC, post_id ASC`. The original `posts_creator_id_idx`
finds the creator's rows but cannot supply that order, so the planner adds a Sort.

**Index added** (in `src/schema.sql`):

```sql
CREATE INDEX posts_creator_published_idx
  ON posts (creator_id, published_at DESC, post_id)
  WHERE deleted_at IS NULL;
```

The column order matches the `ORDER BY` exactly, so rows come back pre-sorted; the
partial predicate `WHERE deleted_at IS NULL` indexes only the rows the endpoint
reads, keeping it small and letting it satisfy the filter as well.

**Before** — bitmap scan on `creator_id`, then a Sort:

```
Limit  (actual time=0.302..0.305 rows=25)  Buffers: shared hit=51
  ->  Sort  (Sort Key: published_at DESC, post_id)  Sort Method: quicksort  Memory: 28kB
        ->  Bitmap Heap Scan on posts  (rows=49)  Filter: (deleted_at IS NULL)
              ->  Bitmap Index Scan on posts_creator_id_idx  (Index Cond: creator_id = 'cr_0006')
Execution Time: 0.324 ms
```

**After** — Index Only Scan, no Sort node, no heap fetches:

```
Limit  (actual time=0.029..0.036 rows=25)  Buffers: shared hit=1 read=3
  ->  Index Only Scan using posts_creator_published_idx on posts  (rows=25)
        Index Cond: (creator_id = 'cr_0006')  Heap Fetches: 0
Execution Time: 0.062 ms
```

The Sort disappears, buffer touches drop from 51 to 4, and the scan is index-only.
**Honest caveat:** at 7,761 rows both plans are sub-millisecond — the point is the
plan *shape*. The `Sort` in the "before" plan is `O(n log n)` in the creator's post
count and its buffer cost grows with the table; on a creator with thousands of
posts, or under concurrency, removing it is the difference that matters. The win is
structural, not the 0.26 ms shown here.

## L3b — Ranking `/creators/top`: tie-break and the small-sample question

`GET /creators/top?metric=&limit=&minPosts=` ranks by the requested metric
(`engagementRate` default; also `totalEngagements`, `postCount`, `followers`).

**Tie-break, in order:**

1. the metric, descending;
2. `postCount` descending — when two creators tie on the metric, the one with
   more posts is the more trustworthy sample and ranks first;
3. `id` ascending — a final, unique key so the ordering is total and paging/repeat
   requests are deterministic.

**Null handling:** for `engagementRate`, creators with no computable rate (D3) are
excluded from the ranking entirely, not sorted last. An unmeasurable creator is not
a ranked one. For `followers`, the single null-follower creator sorts last
(`NULLS LAST`).

**Should a creator with only two posts be able to reach the top?**
Not on the rate ranking. A rate is a mean, and the mean of two posts is dominated
by one lucky post — a single 9%-rate post plus one more would outrank a creator
averaging 6% over fifty, which is not the "performing well" an account manager
means. So `minPosts` (default `1`) trims tiny samples and can be raised
(`?minPosts=10` = "who performs well with a real body of work") or set to `0` to
include the small-sample tail. It is a parameter, not a hidden floor, so the choice
is visible.

**`minPosts` applies only to `engagementRate`.** The other metrics — `followers`,
`postCount`, `totalEngagements` — are absolute totals, not averages, so a small
post count is not a reliability problem for them. Filtering a followers ranking by
post count would wrongly drop a big-audience creator who rarely posts. So for those
metrics `minPosts` is ignored.

## L3c — Cursor pagination and what offset gets wrong

`GET /creators` supports keyset pagination alongside offset. Supplying a `cursor`
(empty string for the first page) switches modes: rows are ordered by the unique,
stable `id`, the next page is `WHERE id > :cursor LIMIT :pageSize`, and the
response carries a `nextCursor` (the last id, base64url) until it is `null`.
Verified: walking the whole set at `pageSize=100` yields all 300 creators, each
exactly once, in id order.

**The failure offset has, concretely.** Offset paging is `ORDER BY id LIMIT 25
OFFSET 25*(page-1)`. It numbers rows by position, and positions move when the set
changes between requests.

- *A row returned twice.* Client reads page 1 — `cr_0001 ... cr_0025`. Before it
  asks for page 2, a creator is inserted whose id sorts inside that range (say
  `cr_0004a`). Every later row shifts down one position. `cr_0025`, which was
  position 25, is now position 26 — and page 2 (`OFFSET 25`) returns it a second
  time.
- *A row missed entirely.* Same setup, but a page-1 creator (`cr_0004`) is deleted
  instead. Every later row shifts up one. `cr_0026`, previously position 26, moves
  into position 25 — inside page 1, which the client already read — so page 2
  (`OFFSET 25`) begins at the old position 27 and `cr_0026` is never returned.

Keyset does not have this failure because it seeks by value, not position: page 2
asks for `id > 'cr_0025'`. An insert or delete among the already-seen ids cannot
shift that boundary, so no unseen row is skipped and no seen row reappears.

**Cost:** keyset can only order by the key it seeks on, so this mode orders by
`id` and ignores `sort`/`dir`/`page`. Offset mode is kept for the arbitrary-sort
list endpoint; cursor mode is the right tool when a client pages straight through a
changing set.

## L3d — Timeseries: default range, size cap, and one query

**Default range.** `from` and `to` are optional. When they are left out the
endpoint uses the **most recent 30 days** (UTC). The response always echoes the
`from`/`to` it actually used, so the client is never guessing which window it got.

**Size cap.** A range is rejected with `400` if it would produce more than **1000
buckets**. Without this, `from=2000-01-01&to=2100-01-01&bucket=day` would generate
~36,500 rows in one response — an easy way to hurt the server. 1000 comfortably
covers any real chart (about three years of days, or twenty of weeks).

**Bucketing.** Times are bucketed in **UTC**; weeks are ISO (Monday-start).
Boundary weeks are partial — the first and last week count only the days inside
`[from, to]`, not the whole calendar week.

**One query.** Existence, gap-filled buckets, and the sums are a single SQL query.
Creator existence rides on every bucket row, so an unknown creator (`404`) is told
apart from a real creator with a flat, all-zero chart without a second lookup. The
same one-query rule holds for `/posts`.
