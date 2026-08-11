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
import type { ListCreatorsQuery, PaginationQuery, TimeseriesQuery, TopQuery } from './schemas.js';

/** Per-post engagement (D1/D4): sum of the non-negative likes/comments/saves. */
const POST_ENGAGEMENTS = `
  (CASE WHEN p.likes    >= 0 THEN p.likes    ELSE 0 END) +
  (CASE WHEN p.comments >= 0 THEN p.comments ELSE 0 END) +
  (CASE WHEN p.saves    >= 0 THEN p.saves    ELSE 0 END)`;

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

const TOP_METRIC_EXPR: Record<TopQuery['metric'], string> = {
  engagementRate: '"engagementRate"',
  totalEngagements: '"totalEngagements"',
  postCount: '"postCount"',
  followers: 'follower_count',
};

/**
 * Ranking for GET /creators/top. Orders by the requested metric, descending.
 *
 * Tie-break (documented in DECISIONS.md): after the metric, more posts wins
 * (postCount DESC) as the larger, more trustworthy sample, then id ASC so the
 * result is fully deterministic. `minPosts` (default 1) keeps a creator with a
 * tiny sample from topping the rate ranking on a single lucky post; set
 * minPosts=0 to allow them.
 *
 * For engagementRate, creators with no computable rate (D3) are excluded rather
 * than sorted last — an unmeasurable creator is not a ranked one.
 */
export async function topCreators(q: TopQuery): Promise<CreatorRow[]> {
  const metricExpr = TOP_METRIC_EXPR[q.metric];
  const nullFilter = q.metric === 'engagementRate' ? 'AND "engagementRate" IS NOT NULL' : '';

  const { rows } = await query<CreatorRow>(
    `${STATS_CTE}
     SELECT * FROM stats
     WHERE "postCount" >= $1 ${nullFilter}
     ORDER BY ${metricExpr} DESC NULLS LAST, "postCount" DESC, id ASC
     LIMIT $2`,
    [q.minPosts, q.limit],
  );
  return rows;
}

export async function getCreator(id: string): Promise<CreatorRow | null> {
  const { rows } = await query<CreatorRow>(
    `${STATS_CTE} SELECT * FROM stats WHERE id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

export interface CursorPage {
  data: CreatorRow[];
  nextCursor: string | null;
}

/**
 * Keyset pagination over /creators, ordered by the unique, stable `id`. The
 * cursor is the last id seen (base64url), and the next page is `id > cursor` —
 * so rows inserted or deleted outside the window never shift it, and no row is
 * skipped or returned twice (the failure mode of OFFSET; see DECISIONS.md).
 *
 * The platform / minFollowers filters still apply. sort/dir/page are ignored in
 * this mode: keyset paging requires ordering by the same unique key it seeks on.
 */
export async function listCreatorsCursor(q: ListCreatorsQuery): Promise<CursorPage> {
  const afterId = q.cursor ? Buffer.from(q.cursor, 'base64url').toString('utf8') : '';

  // Fetch one extra row to learn whether a further page exists.
  const { rows } = await query<CreatorRow>(
    `${STATS_CTE}
     SELECT * FROM stats
     WHERE ($1::text IS NULL OR platform = $1)
       AND ($2::int  IS NULL OR (follower_count IS NOT NULL AND follower_count >= $2))
       AND id > $3
     ORDER BY id ASC
     LIMIT $4`,
    [q.platform ?? null, q.minFollowers ?? null, afterId, q.pageSize + 1],
  );

  const hasMore = rows.length > q.pageSize;
  const data = hasMore ? rows.slice(0, q.pageSize) : rows;
  const nextCursor =
    hasMore && data.length > 0
      ? Buffer.from(data[data.length - 1].id, 'utf8').toString('base64url')
      : null;
  return { data, nextCursor };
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

export interface TimeseriesBucket {
  date: string;
  engagements: number;
}

/**
 * Engagement grouped into UTC day or week buckets between `from` and `to`,
 * inclusive. Every bucket in the range appears even with no posts (engagements
 * 0): a left join from generate_series onto the aggregated posts fills the gaps
 * in SQL, so the caller never has to stitch missing days. Weeks are ISO
 * (Monday-start), the unit Postgres date_trunc('week', ...) uses.
 *
 * Returns null when the creator id is unknown (route answers 404).
 */
export async function getCreatorTimeseries(
  id: string,
  q: TimeseriesQuery,
): Promise<TimeseriesBucket[] | null> {
  const exists = await query<{ one: number }>(`SELECT 1 AS one FROM creators WHERE id = $1`, [id]);
  if (exists.rowCount === 0) return null;

  const unit = q.bucket; // 'day' | 'week' — validated enum, safe to interpolate
  const step = q.bucket === 'week' ? '1 week' : '1 day';

  const { rows } = await query<TimeseriesBucket>(
    `WITH params AS (SELECT $2::date AS from_d, $3::date AS to_d),
     buckets AS (
       SELECT generate_series(
         date_trunc('${unit}', (SELECT from_d FROM params)::timestamp),
         date_trunc('${unit}', (SELECT to_d   FROM params)::timestamp),
         interval '${step}'
       ) AS bucket
     ),
     eng AS (
       SELECT date_trunc('${unit}', p.published_at AT TIME ZONE 'UTC') AS bucket,
              SUM(${POST_ENGAGEMENTS}) AS engagements
       FROM posts p, params
       WHERE p.creator_id = $1
         AND p.deleted_at IS NULL
         AND (p.published_at AT TIME ZONE 'UTC') >= params.from_d
         AND (p.published_at AT TIME ZONE 'UTC') <  params.to_d + interval '1 day'
       GROUP BY 1
     )
     SELECT to_char(b.bucket, 'YYYY-MM-DD') AS date,
            COALESCE(e.engagements, 0)::int AS engagements
     FROM buckets b
     LEFT JOIN eng e ON e.bucket = b.bucket
     ORDER BY b.bucket`,
    [id, q.from, q.to],
  );
  return rows;
}
