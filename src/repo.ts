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
import type { ListCreatorsQuery, PaginationQuery, TopQuery } from './schemas.js';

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
 * Tie-break (see DECISIONS.md L3b): metric, then postCount DESC (a bigger sample
 * wins the tie), then id ASC so the order is fully deterministic.
 *
 * `minPosts` applies only to `engagementRate`, because that metric is a mean and
 * a two-post creator can top it on one lucky post. The absolute metrics
 * (followers, postCount, totalEngagements) are not averages, so filtering them by
 * post count would make no sense — a big-following creator who rarely posts still
 * belongs in a followers ranking. For engagementRate, creators with no computable
 * rate (D3) are also excluded — an unmeasurable creator is not a ranked one.
 */
export async function topCreators(q: TopQuery): Promise<CreatorRow[]> {
  const metricExpr = TOP_METRIC_EXPR[q.metric];

  const conditions: string[] = [];
  const params: unknown[] = [];
  if (q.metric === 'engagementRate') {
    params.push(q.minPosts);
    conditions.push(`"postCount" >= $${params.length}`);
    conditions.push(`"engagementRate" IS NOT NULL`);
  }
  params.push(q.limit);
  const limitParam = `$${params.length}`;
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const { rows } = await query<CreatorRow>(
    `${STATS_CTE}
     SELECT * FROM stats
     ${where}
     ORDER BY ${metricExpr} DESC NULLS LAST, "postCount" DESC, id ASC
     LIMIT ${limitParam}`,
    params,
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

type PostPageRow = { creator_exists: number; total: number } & {
  [K in keyof Post]: Post[K] | null;
};

/**
 * One query, one round trip. It always returns at least one row (the anchor),
 * carrying whether the creator exists and the total live-post count, plus the
 * requested page of posts via a lateral join. This lets us tell three cases apart
 * without a second existence query:
 *   - creator unknown        -> creator_exists = 0            -> route 404s
 *   - creator, no posts / page past the end -> one anchor row, no post rows -> []
 *   - creator with posts      -> one row per post on the page
 *
 * Returns null when the creator id is unknown.
 */
export async function getCreatorPosts(
  id: string,
  q: PaginationQuery,
): Promise<{ data: Post[]; total: number } | null> {
  const offset = (q.page - 1) * q.pageSize;
  const { rows } = await query<PostPageRow>(
    `WITH c AS (SELECT id FROM creators WHERE id = $1),
     live AS (
       SELECT p.* FROM posts p JOIN c ON p.creator_id = c.id WHERE p.deleted_at IS NULL
     )
     SELECT (SELECT count(*) FROM c)::int    AS creator_exists,
            (SELECT count(*) FROM live)::int AS total,
            page.post_id, page.creator_id, page.platform, page.media_type, page.caption,
            page.published_at, page.fetched_at, page.likes, page.comments, page.saves,
            page.shares, page.video_views, page.follower_count_at_post, page.deleted_at
     FROM (SELECT 1) anchor
     LEFT JOIN LATERAL (
       SELECT * FROM live ORDER BY published_at DESC, post_id ASC LIMIT $2 OFFSET $3
     ) page ON true`,
    [id, q.pageSize, offset],
  );

  if (rows[0].creator_exists === 0) return null;
  const total = rows[0].total;
  const data = rows
    .filter((r) => r.post_id !== null)
    .map(({ creator_exists: _e, total: _t, ...post }) => post as Post);
  return { data, total };
}

export interface TimeseriesBucket {
  date: string;
  engagements: number;
}

/** A from/to/bucket already resolved and range-checked by the route. */
export interface ResolvedTimeseries {
  from: string;
  to: string;
  bucket: 'day' | 'week';
}

type TimeseriesRow = { creator_exists: number } & TimeseriesBucket;

/**
 * Engagement grouped into UTC day or week buckets between `from` and `to`,
 * inclusive. Every bucket appears even with no posts (engagements 0): a left join
 * from generate_series onto the aggregated posts fills the gaps in SQL. Weeks are
 * ISO (Monday-start), the unit Postgres date_trunc('week', ...) uses.
 *
 * One query: creator existence rides on every bucket row, so no separate lookup
 * is needed. Returns null when the creator id is unknown (route answers 404).
 */
export async function getCreatorTimeseries(
  id: string,
  q: ResolvedTimeseries,
): Promise<TimeseriesBucket[] | null> {
  const unit = q.bucket; // 'day' | 'week' — validated enum, safe to interpolate
  const step = q.bucket === 'week' ? '1 week' : '1 day';

  const { rows } = await query<TimeseriesRow>(
    `WITH c AS (SELECT id FROM creators WHERE id = $1),
     params AS (SELECT $2::date AS from_d, $3::date AS to_d),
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
     SELECT (SELECT count(*) FROM c)::int AS creator_exists,
            to_char(b.bucket, 'YYYY-MM-DD') AS date,
            COALESCE(e.engagements, 0)::int AS engagements
     FROM buckets b
     LEFT JOIN eng e ON e.bucket = b.bucket
     ORDER BY b.bucket`,
    [id, q.from, q.to],
  );

  if (rows.length === 0 || rows[0].creator_exists === 0) return null;
  return rows.map(({ date, engagements }) => ({ date, engagements }));
}
