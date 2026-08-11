/**
 * All engagement rules live here, and nowhere else.
 *
 * Keeping them in one module means a rule change is a change in one file, and
 * gives the API layer nothing to decide for itself.
 */

import type { Creator, Post, CreatorStats } from './types.js';

/**
 * A metric is usable when it is a real, non-negative number.
 *
 * `null` means the platform never returned the field, and a negative value is a
 * bad upstream correction. Neither is a measurement, so both are treated as
 * unknown rather than as zero.
 */
export function isUsableMetric(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value >= 0;
}

/**
 * D1 — engagements are summed from whichever of likes/comments/saves are
 * usable. `shares` is deliberately excluded: the definition shares a numerator
 * with engagement rate.
 *
 * A post with an unknown field still contributes what is known, so the result is
 * a floor rather than a guess.
 */
export function postEngagements(post: Post): number {
  let total = 0;
  if (isUsableMetric(post.likes)) total += post.likes;
  if (isUsableMetric(post.comments)) total += post.comments;
  if (isUsableMetric(post.saves)) total += post.saves;
  return total;
}

/** Every metric present, so the engagement total is complete rather than partial. */
export function hasCompleteMetrics(post: Post): boolean {
  return (
    isUsableMetric(post.likes) &&
    isUsableMetric(post.comments) &&
    isUsableMetric(post.saves)
  );
}

/**
 * D2 — the rate needs a denominator that is both known and greater than zero.
 *
 * `null` (unknown) and `0` (known to be zero) are different states, but a ratio
 * can be computed from neither.
 */
export function hasUsableDenominator(post: Post): boolean {
  return post.follower_count_at_post !== null && post.follower_count_at_post > 0;
}

/**
 * A post produces an engagement rate only when the numerator is complete and the
 * denominator is usable. Returns null otherwise — never NaN, never Infinity.
 */
export function postEngagementRate(post: Post): number | null {
  if (!hasCompleteMetrics(post)) return null;
  if (!hasUsableDenominator(post)) return null;
  return postEngagements(post) / (post.follower_count_at_post as number);
}

/**
 * Roll a creator's live posts into the three reported figures.
 *
 * D3 — `postCount` and `totalEngagements` are counts and are reported normally.
 * `engagementRate` is the mean of the eligible post rates, or `null` when no
 * post is eligible. A count of nothing is zero; an average of nothing is not.
 *
 * Callers must pass posts that are already deduplicated and free of deleted
 * rows; see loadData().
 */
export function computeCreatorStats(posts: Post[]): CreatorStats {
  let totalEngagements = 0;
  let rateSum = 0;
  let rateCount = 0;

  for (const post of posts) {
    totalEngagements += postEngagements(post);

    const rate = postEngagementRate(post);
    if (rate !== null) {
      rateSum += rate;
      rateCount += 1;
    }
  }

  return {
    postCount: posts.length,
    totalEngagements,
    engagementRate: rateCount === 0 ? null : rateSum / rateCount,
  };
}

/** Attach stats to a creator for the API response. */
export function withStats(creator: Creator, posts: Post[]) {
  return { ...creator, ...computeCreatorStats(posts) };
}
