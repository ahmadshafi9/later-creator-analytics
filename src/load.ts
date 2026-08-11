/**
 * Idempotent loader: creates the schema if needed, then upserts creators and
 * posts from the JSON files. Running it twice does not create duplicates —
 * every row is keyed by its primary key and re-inserts resolve with ON CONFLICT.
 *
 * The same three source problems handled in data.ts are handled here, at the
 * boundary where data enters the database:
 *   - duplicate post_id  -> collapsed by dedupePosts (latest fetched_at wins,
 *                           deletion is sticky)
 *   - orphan creator_id  -> quarantined before insert so the FK never trips
 *   - deleted posts      -> KEPT as rows (deleted_at set); excluded at query time
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { dedupePosts } from './data.js';
import { pool, closePool } from './db.js';
import type { Creator, Post } from './types.js';

const here = dirname(fileURLToPath(import.meta.url));
const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;

/** Upsert rows in chunks small enough to stay under Postgres' parameter limit. */
async function bulkUpsert(
  table: string,
  columns: string[],
  conflictKey: string,
  rows: unknown[][],
): Promise<void> {
  if (rows.length === 0) return;
  const updates = columns
    .filter((c) => c !== conflictKey)
    .map((c) => `${c} = EXCLUDED.${c}`)
    .join(', ');
  const maxParams = 60000;
  const chunkSize = Math.max(1, Math.floor(maxParams / columns.length));

  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const values = chunk
      .map(
        (_, r) =>
          `(${columns.map((_, c) => `$${r * columns.length + c + 1}`).join(', ')})`,
      )
      .join(', ');
    const params = chunk.flat();
    await pool.query(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${values}
       ON CONFLICT (${conflictKey}) DO UPDATE SET ${updates}`,
      params,
    );
  }
}

export interface LoadResult {
  creators: number;
  posts: number;
  deleted: number;
  orphans: number;
}

/**
 * Create the schema if needed and upsert everything. Idempotent and safe to call
 * repeatedly (used by both the CLI and the integration tests). Does not close the
 * pool — the caller owns its lifetime.
 */
export async function load(): Promise<LoadResult> {
  const creators = readJson<Creator[]>('creators.json');
  const rawPosts = readJson<Post[]>('posts.json');

  // Schema first (idempotent: every statement is IF NOT EXISTS).
  await pool.query(readFileSync(join(here, 'schema.sql'), 'utf8'));

  const creatorIds = new Set(creators.map((c) => c.id));
  const posts = dedupePosts(rawPosts);

  const kept: Post[] = [];
  let orphans = 0;
  for (const p of posts) {
    if (creatorIds.has(p.creator_id)) kept.push(p);
    else orphans += 1;
  }

  await bulkUpsert(
    'creators',
    ['id', 'handle', 'display_name', 'platform', 'niche', 'country', 'follower_count', 'verified', 'created_at'],
    'id',
    creators.map((c) => [
      c.id, c.handle, c.display_name, c.platform, c.niche, c.country, c.follower_count, c.verified, c.created_at,
    ]),
  );

  await bulkUpsert(
    'posts',
    ['post_id', 'creator_id', 'platform', 'media_type', 'caption', 'published_at', 'fetched_at',
     'likes', 'comments', 'saves', 'shares', 'video_views', 'follower_count_at_post', 'deleted_at'],
    'post_id',
    kept.map((p) => [
      p.post_id, p.creator_id, p.platform, p.media_type, p.caption, p.published_at, p.fetched_at,
      p.likes, p.comments, p.saves, p.shares, p.video_views, p.follower_count_at_post, p.deleted_at,
    ]),
  );

  const deleted = kept.filter((p) => p.deleted_at !== null).length;
  return { creators: creators.length, posts: kept.length, deleted, orphans };
}

/** CLI entrypoint: run the load, report, and close the pool. */
async function main(): Promise<void> {
  const r = await load();
  console.log(
    `loaded ${r.creators} creators, ${r.posts} posts ` +
      `(${r.deleted} deleted, kept for auditing), quarantined ${r.orphans} orphan posts`,
  );
}

// Only run when invoked directly (tsx src/load.ts), not when imported by tests.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => closePool());
}
