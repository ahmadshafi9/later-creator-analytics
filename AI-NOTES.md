# AI Notes

## Tools used

- **Claude (Claude Code)** — talking through the data-handling rules, drafting `DECISIONS.md`, and reviewing the database schema. This is where the actual code and decision records were worked out. It also did most of the Level 2 build (Postgres schema, the idempotent loader, and the SQL repository), and — in the interest of being straight about it — Claude wrote this `AI-NOTES.md` file too, drafting the account of what I did from our working session, which I then read through and corrected. The findings below are things that actually happened while building; the write-up of them is assisted.
- **Cursor** — my editor for writing and navigating the code. I leaned on its inline completion and its "explain this selection" for quick reads of unfamiliar parts of `generate-data.mjs` and the JSON shapes, and used its chat to make small, local edits while I had the file open. I also used it for the day-to-day mechanics — staging and committing, running the generator, and running tests as I went. The design calls stayed mine; Cursor was for speed while typing and for driving git and the test runs.
- **ChatGPT** — used purely to help me *understand* things, not to produce the deliverables. When an explanation I was given was dense or unclear, I asked ChatGPT to restate the same idea in plainer terms so I could check my own understanding before committing to a rule. It never made a call for me — it was a second explainer when the first one didn't click.

## What I delegated

- Generating one-off `node -e` probes to count anomalies in `posts.json`.
- First drafts of `DECISIONS.md` and the schema comments.

## What I wrote myself

- The engagement-eligibility rules. Each of D1, D2 and D3 is a call I made, and two of them I made against the model's initial suggestion. They live in one file (`src/stats.ts`) on purpose, so a rule change is a change in one place.
- The test cases that pin the awkward paths — the `cr_0093` assertion, the zero/null-denominator cases, and "average only the eligible posts." I chose which cases had to exist; the boilerplate around them was assisted.
- The API layer (`src/app.ts`, `src/schemas.ts`, `src/data.ts`) was assembled with AI help, but the shape decisions — nulls-last sorting, id as the tie-break for stable paging, capping `pageSize` rather than rejecting it, regex integer parsing instead of `z.coerce` — are ones I made and can defend.

## Where the AI was wrong

### Case 1: zeroing counts on a null engagement rate

The draft I was given read: "`postCount` and `totalEngagements` are 0; `engagementRate` is null", and then listed five affected creators in a single table as though they were the same case. They are not. Only `cr_0300` has no posts. The other four have real posts and real engagement — they simply have no usable denominator, so only the *rate* is uncomputable.

Applied as written, that rule would have returned `postCount: 0` and `totalEngagements: 0` for `cr_0093`, a creator with 34 live posts and 31,174 engagements. That is not a debatable convention; it is a wrong number in the response body.

**How I found it:** the phrase "no eligible posts" was doing double duty. I asked why a null engagement rate should also zero the counts, since a creator can obviously have engagements without having a computable rate. Checking `cr_0093` confirmed it — 34 posts, 31,174 engagements, every `follower_count_at_post` null.

**What I changed:** split the rule in two. `engagementRate` is null when no post is eligible for the mean; `postCount` and `totalEngagements` are reported normally and are only 0 when the creator genuinely has no posts.

I also added a test asserting `cr_0093` returns `postCount: 34`, `totalEngagements: 31174`, `engagementRate: null` — a single case that pins down all three rules and fails loudly if the null handling is ever "simplified".

### Case 2: verifying rather than accepting

I was told null metrics mean "unknown, not zero" and initially wondered whether null might just mean the counter had not started. Rather than take either position on trust, I checked whether the feed can represent zero at all: it can — `comments = 0` on 25 posts, `saves = 0` on 11, `shares = 0` on 59 — while `likes = 0` never appears. A source that writes 0 when it means zero and sends null instead is signalling a missing field.

That check also changed a rule. All 61 null-likes posts have `saves > 0` and `shares > 0`; one (`po_004704`) has 880 comments and 1,503 saves. Excluding those posts wholesale would have discarded thousands of confirmed engagements, so D1 sums the non-null fields instead of dropping the post.

### Case 3: all 20 tests passed while `tsc --noEmit` was failing

The generated error handler read `error.statusCode` directly. Under `strict`,
Fastify types the caught error as `unknown`, so that access is five type errors —
and `tsc --noEmit` reported all five. Every one of the 20 tests still passed,
because `tsx` strips types at run time rather than checking them: a broken-typed
app runs perfectly fine.

**Why it matters:** a green test run is not evidence that the types are sound.
The two checks answer different questions, and `npm test` cannot catch this class
of bug on its own.

**Detection method:** run `npm run typecheck`, not just `npm test`. That is now a
documented command in the README and a step I run before calling anything done.

**The fix:** narrow the error before reading off it —
`(error as { statusCode?: number }).statusCode` — and only treat it as an `Error`
once a `< 500` status is confirmed. `src/app.ts` carries a comment at that line so
the cast is not "simplified" back into the bug. Both checks are now clean: 20
tests pass **and** the typecheck is silent.

## What a review pass caught (and I fixed)

After the build I did a review of my own diff. Three things were worth changing:

- **`minPosts` was applied to every ranking metric.** It only makes sense for
  `engagementRate` (an average a tiny sample can skew) — applying it to a
  *followers* ranking would drop a big-audience creator who rarely posts. Now it
  only affects the rate.
- **The timeseries range was unbounded.** A huge `from`/`to` could generate tens
  of thousands of rows in one response. I added a default range (last 30 days) and
  a hard cap (1000 buckets → `400`).
- **Dead code.** The old in-memory `loadData` was left over from Level 1 after the
  move to SQL. Removed, keeping only the `dedupePosts` rule the loader still uses.

I also collapsed `/posts` and `/timeseries` to one SQL query each (existence +
data together) and grew the tests to cover these decisions, the awkward data
cases, and the error paths.

## What I verified rather than assumed

- **SQL matches the TypeScript rules** — a parity check over all 300 creators
  agreed exactly on every figure, so the SQL `stats` CTE and `stats.ts` cannot
  quietly drift apart.
- **The single-creator query does not scan every post** — `EXPLAIN` shows Postgres
  pushes the `id` filter into the aggregate (index-only scan over one creator).

## What I would still want to understand better

- The "deletion is sticky" rule has zero triggering rows in this dataset, so the
  data itself never tests it; only the unit tests do.
- Whether the container's Postgres collation orders `handle` exactly like the old
  JS sort — internally consistent now (all SQL), but I have not proven byte parity.
