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
