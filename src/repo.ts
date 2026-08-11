/**
 * The SQL that backs the Level 1 endpoints. Filtering, sorting, pagination and
 * every aggregate happen in Postgres — JavaScript never loads the full dataset
 * to slice it.
 *
 * The engagement rules from stats.ts are expressed once here, in the `stats`
 * CTE, and must stay in step with it:
 *   - a metric counts only when it is present and non-negative
 *     (`x >= 0` is false for NULL and for negatives, so both fall to 0);
 *   - totalEngagements sums likes+comments+saves (never shares), as a floor;
 *   - a post's rate exists only with all three metrics present and a follower
 *     count > 0, otherwise it is NULL and AVG ignores it;
 *   - a creator with no eligible rate gets engagementRate NULL, but postCount
 *     and totalEngagements are still real counts.
 * Deleted posts are excluded by the join predicate, so they touch no aggregate.
 */

import { query } from './db.js';
import type { Creator, Post } from './types.js';
import type { ListCreatorsQuery, PaginationQuery } from './schemas.js';

export interface CreatorRow extends Creator {
  postCount: number;
  totalEngagements: number;
  engagementRate: number | null;
}

const STATS_CTE = `
  WITH stats AS (
    SELECT
      c.id, c.handle, c.display_name, c.platform, c.niche, c.country,
      c.follower_count, c.verified, c.created_at,
      COUNT(p.post_id)::int AS "postCount",
      COALESCE(SUM(
        (CASE WHEN p.likes    >= 0 THEN p.likes    ELSE 0 END) +
        (CASE WHEN p.comments >= 0 THEN p.comments ELSE 0 END) +
        (CASE WHEN p.saves    >= 0 THEN p.saves    ELSE 0 END)
      ), 0)::int AS "totalEngagements",
      AVG(
        CASE
          WHEN p.likes >= 0 AND p.comments >= 0 AND p.saves >= 0
               AND p.follower_count_at_post > 0
          THEN (p.likes + p.comments + p.saves)::double precision / p.follower_count_at_post
        END
      ) AS "engagementRate"
    FROM creators c
    LEFT JOIN posts p ON p.creator_id = c.id AND p.deleted_at IS NULL
    GROUP BY c.id
  )
`;

/** Whitelist: query param -> safe SQL sort expression. Never interpolate raw input. */
const SORT_EXPR: Record<ListCreatorsQuery['sort'], string> = {
  handle: 'lower(trim(handle))',
  followers: 'follower_count',
  engagementRate: '"engagementRate"',
  postCount: '"postCount"',
};

type StatsDbRow = CreatorRow & { full_count: number };

/** Postgres returns timestamptz as strings via this cast, matching the JSON shape. */
function stripCount<T extends { full_count: number }>(row: T): Omit<T, 'full_count'> {
  const { full_count, ...rest } = row;
  return rest;
}

export async function listCreators(
  q: ListCreatorsQuery,
): Promise<{ data: CreatorRow[]; total: number }> {
  // NULLS LAST in both directions matches the in-memory sort; id breaks ties so
  // paging is deterministic (handles are not unique).
  const orderBy = `${SORT_EXPR[q.sort]} ${q.dir === 'desc' ? 'DESC' : 'ASC'} NULLS LAST, id ASC`;
  const offset = (q.page - 1) * q.pageSize;

  const { rows } = await query<StatsDbRow>(
    `${STATS_CTE}
     SELECT *, COUNT(*) OVER()::int AS full_count
     FROM stats
     WHERE ($1::text IS NULL OR platform = $1)
       AND ($2::int  IS NULL OR (follower_count IS NOT NULL AND follower_count >= $2))
     ORDER BY ${orderBy}
     LIMIT $3 OFFSET $4`,
    [q.platform ?? null, q.minFollowers ?? null, q.pageSize, offset],
  );

  const total = rows.length > 0 ? rows[0].full_count : 0;
  return { data: rows.map(stripCount) as CreatorRow[], total };
}

export async function getCreator(id: string): Promise<CreatorRow | null> {
  const { rows } = await query<CreatorRow>(
    `${STATS_CTE} SELECT * FROM stats WHERE id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

/** Returns null when the creator id is unknown, so the route can answer 404. */
export async function getCreatorPosts(
  id: string,
  q: PaginationQuery,
): Promise<{ data: Post[]; total: number } | null> {
  const exists = await query<{ one: number }>(`SELECT 1 AS one FROM creators WHERE id = $1`, [id]);
  if (exists.rowCount === 0) return null;

  const offset = (q.page - 1) * q.pageSize;
  const { rows } = await query<Post & { full_count: number }>(
    `SELECT post_id, creator_id, platform, media_type, caption,
            published_at, fetched_at, likes, comments, saves, shares,
            video_views, follower_count_at_post, deleted_at,
            COUNT(*) OVER()::int AS full_count
     FROM posts
     WHERE creator_id = $1 AND deleted_at IS NULL
     ORDER BY published_at DESC, post_id ASC
     LIMIT $2 OFFSET $3`,
    [id, q.pageSize, offset],
  );

  const total = rows.length > 0 ? rows[0].full_count : 0;
  return { data: rows.map(stripCount) as Post[], total };
}
