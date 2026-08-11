/**
 * Post normalisation shared by the loader. The dataset has duplicate post_ids
 * (the same post fetched more than once) and posts marked deleted; both are
 * resolved here, once, because they are properties of the data, not of a request.
 */

import type { Post } from './types.js';

/** Milliseconds since epoch. Mixed UTC offsets parse correctly; strings do not sort. */
export function instant(iso: string): number {
  return Date.parse(iso);
}

/**
 * Collapse duplicate post_ids to one row each. The snapshot with the latest
 * fetched_at wins, but deletion is monotonic: once a post is taken down it stays
 * down, even if a later snapshot omits the flag. Deleted rows are KEPT in the
 * result (the DB loader needs them); callers that build aggregates filter them.
 */
export function dedupePosts(rawPosts: Post[]): Post[] {
  const bestByPostId = new Map<string, Post>();
  for (const post of rawPosts) {
    const existing = bestByPostId.get(post.post_id);
    if (!existing || instant(post.fetched_at) > instant(existing.fetched_at)) {
      const deleted_at = post.deleted_at ?? existing?.deleted_at ?? null;
      bestByPostId.set(post.post_id, { ...post, deleted_at });
    } else if (post.deleted_at && !existing.deleted_at) {
      bestByPostId.set(post.post_id, { ...existing, deleted_at: post.deleted_at });
    }
  }
  return [...bestByPostId.values()];
}
