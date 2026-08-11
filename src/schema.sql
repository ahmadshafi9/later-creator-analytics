-- Level 2 schema. Real types and constraints for the creator/post dataset.
--
-- Notes on deliberate choices:
--   * Metric columns are plain nullable integers with NO non-negative CHECK.
--     The dataset contains negative metrics on purpose (a data-quality case);
--     the engagement rules decide how to treat them, so the table must be able
--     to hold them rather than reject the load.
--   * follower_count / follower_count_at_post are nullable: "unknown" is a real
--     state in this data and is distinct from zero.
--   * Timestamps are timestamptz so mixed UTC offsets in published_at
--     ("...-08:00", "...+09:00", "...Z") compare as points in time, not strings.

CREATE TABLE IF NOT EXISTS creators (
  id             text        PRIMARY KEY,
  handle         text        NOT NULL,
  display_name   text        NOT NULL,
  platform       text        NOT NULL CHECK (platform IN ('instagram', 'tiktok', 'youtube')),
  niche          text        NOT NULL,
  country        text        NOT NULL,
  follower_count integer,
  verified       boolean     NOT NULL,
  created_at     timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS posts (
  post_id                text        PRIMARY KEY,
  -- FK enforces referential integrity; the loader quarantines orphan posts
  -- (unknown creator_id) before insert so this constraint never trips.
  creator_id             text        NOT NULL REFERENCES creators (id),
  platform               text        NOT NULL CHECK (platform IN ('instagram', 'tiktok', 'youtube')),
  media_type             text        NOT NULL,
  caption                text        NOT NULL,
  published_at           timestamptz NOT NULL,
  fetched_at             timestamptz NOT NULL,
  likes                  integer,
  comments               integer,
  saves                  integer,
  shares                 integer,
  video_views            integer,
  follower_count_at_post integer,
  deleted_at             timestamptz
);

-- The list endpoint joins every post by creator_id for aggregation.
CREATE INDEX IF NOT EXISTS posts_creator_id_idx ON posts (creator_id);

-- Level 3: serves GET /creators/:id/posts. The column order matches the query's
-- ORDER BY (published_at DESC, post_id ASC) within a creator, so Postgres can
-- return rows already sorted instead of adding a Sort node. Partial on
-- deleted_at IS NULL because that is exactly the rows the endpoint reads, which
-- keeps the index small and lets it satisfy the filter too. See DECISIONS.md
-- for the EXPLAIN ANALYZE before/after.
CREATE INDEX IF NOT EXISTS posts_creator_published_idx
  ON posts (creator_id, published_at DESC, post_id)
  WHERE deleted_at IS NULL;
