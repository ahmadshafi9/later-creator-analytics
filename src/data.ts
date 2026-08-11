/**
 * Loads the JSON files once at startup and normalises them.
 *
 * Three source problems are resolved here rather than at query time, because
 * they are properties of the dataset, not of any particular request:
 *   - duplicate post_id     (14 pairs; the later snapshot is truthful)
 *   - deleted posts         (43; excluded from every aggregate by definition)
 *   - orphan creator_id     (5; reference creators that do not exist)
 */

import { readFileSync } from 'node:fs';
import type { Creator, Post } from './types.js';

export interface Dataset {
  creators: Creator[];
  creatorsById: Map<string, Creator>;
  /** Live, deduplicated posts, newest first, grouped by creator. */
  postsByCreator: Map<string, Post[]>;
  rejected: { post_id: string; reason: string }[];
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

/** Milliseconds since epoch. Mixed UTC offsets parse correctly; strings do not sort. */
export function instant(iso: string): number {
  return Date.parse(iso);
}

export function loadData(creatorsPath: string, postsPath: string): Dataset {
  const creators = readJson<Creator[]>(creatorsPath);
  const rawPosts = readJson<Post[]>(postsPath);

  const creatorsById = new Map(creators.map((c) => [c.id, c]));
  const rejected: { post_id: string; reason: string }[] = [];

  // Deduplicate: the snapshot with the latest fetched_at wins.
  const bestByPostId = new Map<string, Post>();
  for (const post of rawPosts) {
    const existing = bestByPostId.get(post.post_id);
    if (!existing || instant(post.fetched_at) > instant(existing.fetched_at)) {
      // Deletion is monotonic: once taken down, a post stays down even if a
      // later snapshot omits the flag.
      const deleted_at = post.deleted_at ?? existing?.deleted_at ?? null;
      bestByPostId.set(post.post_id, { ...post, deleted_at });
    } else if (post.deleted_at && !existing.deleted_at) {
      bestByPostId.set(post.post_id, { ...existing, deleted_at: post.deleted_at });
    }
  }

  const postsByCreator = new Map<string, Post[]>();
  for (const creator of creators) postsByCreator.set(creator.id, []);

  for (const post of bestByPostId.values()) {
    if (post.deleted_at !== null) continue;
    const bucket = postsByCreator.get(post.creator_id);
    if (!bucket) {
      rejected.push({ post_id: post.post_id, reason: 'unknown creator_id' });
      continue;
    }
    bucket.push(post);
  }

  // Newest first, by actual instant. Tiebreak on post_id keeps paging stable.
  for (const bucket of postsByCreator.values()) {
    bucket.sort(
      (a, b) =>
        instant(b.published_at) - instant(a.published_at) ||
        a.post_id.localeCompare(b.post_id),
    );
  }

  return { creators, creatorsById, postsByCreator, rejected };
}
