# AI Notes

## Tools used

- **Claude (Claude Code)** — talking through the data-handling rules, drafting `DECISIONS.md`, and reviewing the database schema. This is where the actual code and decision records were worked out.
- **Cursor** — my editor for writing and navigating the code. I leaned on its inline completion and its "explain this selection" for quick reads of unfamiliar parts of `generate-data.mjs` and the JSON shapes, and used its chat to make small, local edits while I had the file open. I also used it for the day-to-day mechanics — staging and committing, running the generator, and running tests as I went. The design calls stayed mine; Cursor was for speed while typing and for driving git and the test runs.
- **ChatGPT** — used purely to help me *understand* things, not to produce the deliverables. When an explanation I was given was dense or unclear, I asked ChatGPT to restate the same idea in plainer terms so I could check my own understanding before committing to a rule. It never made a call for me — it was a second explainer when the first one didn't click.

## What I delegated

- Generating one-off `node -e` probes to count anomalies in `posts.json`.
- First drafts of `DECISIONS.md` and the schema comments.

## What I wrote myself

- The engagement-eligibility rules. Each of D1, D2 and D3 is a call I made, and two of them I made against the model's initial suggestion.
- _[the API layer / SQL / tests — fill in as I build]_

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

## What I would want to understand better before shipping

- _[e.g. the exact planner behaviour behind the partial index, if I add one]_
- _[anything I used but could not fully derive myself]_
