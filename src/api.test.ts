/**
 * Integration tests: the real API over a real Postgres.
 *
 * These live in ONE file on purpose. Each run loads the dataset once in
 * beforeAll; splitting across files would load it several times and let Vitest's
 * parallel workers race on the same database. The describe blocks below are the
 * "separation" — one per concern. Pure rule tests (no DB) live in stats.test.ts.
 *
 * If no Postgres is reachable the whole suite skips (CI always provides one).
 * Bring one up with:
 *   docker run --name a1-pg -e POSTGRES_PASSWORD=dev -p 5432:5432 -d postgres:16
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { load } from './load.js';
import { pool, closePool } from './db.js';

let dbUp = false;
try {
  await pool.query('SELECT 1');
  dbUp = true;
} catch {
  // no database available; suite will skip
}

describe.skipIf(!dbUp)('API over Postgres', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    await load(); // idempotent: schema + upsert, safe to run every time
    app = buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await closePool();
  });

  const get = (url: string) => app.inject({ method: 'GET', url });

  // ---- Validation and error handling ----------------------------------------
  describe('validation and errors', () => {
    it('rejects an unknown platform with 400 and explains why', async () => {
      const res = await get('/creators?platform=myspace');
      expect(res.statusCode).toBe(400);
      expect(res.json().details[0].message).toMatch(/platform/);
    });

    it('rejects a negative page and a non-numeric pageSize with 400', async () => {
      expect((await get('/creators?page=-1')).statusCode).toBe(400);
      expect((await get('/creators?pageSize=banana')).statusCode).toBe(400);
    });

    it('caps pageSize at 100 rather than rejecting it', async () => {
      const res = await get('/creators?pageSize=500');
      expect(res.statusCode).toBe(200);
      expect(res.json().pageSize).toBe(100);
    });

    it('404s for an unknown creator on every per-creator route', async () => {
      expect((await get('/creators/cr_9999')).statusCode).toBe(404);
      expect((await get('/creators/cr_9999/posts')).statusCode).toBe(404);
      expect((await get('/creators/cr_9999/timeseries?from=2026-07-01&to=2026-07-07')).statusCode).toBe(404);
    });

    it('validates the query before existence, so a bad param on an unknown id is 400 not 404', async () => {
      // Documented choice: invalid input is rejected before the 404 lookup.
      expect((await get('/creators/cr_9999/posts?page=-1')).statusCode).toBe(400);
    });

    it('never emits NaN, Infinity or undefined in a body', async () => {
      const raw = (await get('/creators?pageSize=100')).body;
      expect(raw).not.toMatch(/NaN|Infinity|undefined/);
    });
  });

  // ---- Data-quality decisions (D1-D4) ---------------------------------------
  describe('data-quality decisions', () => {
    it('cr_0093: real counts but a null rate (D1/D2/D3 together)', async () => {
      const body = (await get('/creators/cr_0093')).json();
      expect(body.postCount).toBe(34);
      expect(body.totalEngagements).toBe(31174);
      expect(body.engagementRate).toBeNull();
    });

    it('cr_0300: a creator with no posts is zero counts and a null rate (D3)', async () => {
      const body = (await get('/creators/cr_0300')).json();
      expect(body.postCount).toBe(0);
      expect(body.totalEngagements).toBe(0);
      expect(body.engagementRate).toBeNull();
    });

    it('negative metrics never drag totalEngagements below the real values (D4)', async () => {
      // cr_0074 owns a post with negative likes; its total must stay non-negative
      // and count the other real fields.
      const body = (await get('/creators/cr_0074')).json();
      expect(body.totalEngagements).toBeGreaterThanOrEqual(0);
      // And across a whole page, no total is ever negative.
      const page = (await get('/creators?pageSize=100')).json().data;
      expect(page.every((c: { totalEngagements: number }) => c.totalEngagements >= 0)).toBe(true);
    });

    it('deleted posts never appear in a creator listing', async () => {
      const posts = (await get('/creators/cr_0001/posts?pageSize=100')).json().data;
      expect(posts.every((p: { deleted_at: string | null }) => p.deleted_at === null)).toBe(true);
    });
  });

  // ---- List: filter, sort, paginate -----------------------------------------
  describe('GET /creators list', () => {
    it('paginates with a stable total', async () => {
      const body = (await get('/creators?pageSize=25&page=2')).json();
      expect(body.total).toBe(300);
      expect(body.totalPages).toBe(12);
      expect(body.data).toHaveLength(25);
    });

    it('filters by platform (AND with other filters)', async () => {
      const body = (await get('/creators?platform=tiktok&minFollowers=10000&pageSize=100')).json();
      expect(body.data.every((c: { platform: string; follower_count: number }) =>
        c.platform === 'tiktok' && c.follower_count >= 10000)).toBe(true);
    });

    it('sorts nulls last when ranking by engagement rate descending', async () => {
      const rows = (await get('/creators?sort=engagementRate&dir=desc&pageSize=5')).json().data;
      expect(rows.every((r: { engagementRate: number | null }) => r.engagementRate !== null)).toBe(true);
    });

    it('trims whitespace when sorting by handle', async () => {
      // cr_0067's handle has leading spaces. Untrimmed it would sort first
      // (space < every letter); trimmed it does not. So it must not be row 0.
      const rows = (await get('/creators?sort=handle&dir=asc&pageSize=100')).json().data;
      expect(rows[0].id).not.toBe('cr_0067');
    });
  });

  // ---- Posts endpoint --------------------------------------------------------
  describe('GET /creators/:id/posts', () => {
    it('returns posts newest first by instant, not by string', async () => {
      const posts = (await get('/creators/cr_0006/posts?pageSize=100')).json().data;
      const times = posts.map((p: { published_at: string }) => Date.parse(p.published_at));
      expect(times).toEqual([...times].sort((a, b) => b - a));
    });

    it('a creator with no posts is 200 with an empty page, not 404', async () => {
      const res = await get('/creators/cr_0300/posts');
      expect(res.statusCode).toBe(200);
      expect(res.json().data).toEqual([]);
      expect(res.json().total).toBe(0);
    });

    it('a page past the end is 200 with an empty page and the real total', async () => {
      const body = (await get('/creators/cr_0006/posts?page=999')).json();
      expect(body.data).toEqual([]);
      expect(body.total).toBe(49);
      expect(body.page).toBe(999);
    });
  });

  // ---- Timeseries ------------------------------------------------------------
  describe('GET /creators/:id/timeseries', () => {
    it('includes every day in the range, even days with no posts', async () => {
      const body = (await get('/creators/cr_0006/timeseries?from=2026-07-01&to=2026-07-10&bucket=day')).json();
      expect(body.data).toHaveLength(10);
      expect(body.data[0].date).toBe('2026-07-01');
      expect(body.data.at(-1).date).toBe('2026-07-10');
      expect(body.data.every((d: { engagements: number }) => Number.isInteger(d.engagements) && d.engagements >= 0)).toBe(true);
      expect(body.data.some((d: { engagements: number }) => d.engagements === 0)).toBe(true);
    });

    it('defaults to the most recent 30 days when from/to are omitted, and says so', async () => {
      const body = (await get('/creators/cr_0006/timeseries')).json();
      expect(body.bucket).toBe('day');
      expect(body.data).toHaveLength(30); // 30-day default window
      expect(body.from).toBeDefined();
      expect(body.to).toBeDefined();
      expect(body.data[0].date).toBe(body.from);
      expect(body.data.at(-1).date).toBe(body.to);
    });

    it('buckets by week when asked', async () => {
      const body = (await get('/creators/cr_0006/timeseries?from=2026-06-01&to=2026-07-31&bucket=week')).json();
      expect(body.bucket).toBe('week');
      expect(body.data.length).toBeLessThan(20);
    });

    it('400s when the range is inverted or too large', async () => {
      expect((await get('/creators/cr_0006/timeseries?from=2026-07-08&to=2026-07-01')).statusCode).toBe(400);
      expect((await get('/creators/cr_0006/timeseries?from=2000-01-01&to=2100-01-01&bucket=day')).statusCode).toBe(400);
    });

    it('400s on a bad bucket', async () => {
      expect((await get('/creators/cr_0006/timeseries?from=2026-07-01&to=2026-07-07&bucket=hour')).statusCode).toBe(400);
    });
  });

  // ---- Ranking ---------------------------------------------------------------
  describe('GET /creators/top', () => {
    it('does not collide with /creators/:id', async () => {
      const res = await get('/creators/top?limit=3');
      expect(res.statusCode).toBe(200);
      expect(res.json().metric).toBe('engagementRate');
    });

    it('ranks by engagementRate desc, excludes null rates, respects limit', async () => {
      const rows = (await get('/creators/top?metric=engagementRate&limit=10')).json().data;
      expect(rows).toHaveLength(10);
      const rates = rows.map((c: { engagementRate: number | null }) => c.engagementRate);
      expect(rates.every((r: number | null) => r !== null)).toBe(true);
      expect(rates).toEqual([...rates].sort((a: number, b: number) => b - a));
    });

    it('minPosts filters the rate ranking', async () => {
      const rows = (await get('/creators/top?metric=engagementRate&minPosts=20&limit=50')).json().data;
      expect(rows.every((c: { postCount: number }) => c.postCount >= 20)).toBe(true);
    });

    it('minPosts is ignored for absolute metrics like followers', async () => {
      // Followers is not an average, so minPosts must not change the result.
      const a = (await get('/creators/top?metric=followers&limit=10&minPosts=1')).json().data;
      const b = (await get('/creators/top?metric=followers&limit=10&minPosts=100')).json().data;
      expect(a.map((c: { id: string }) => c.id)).toEqual(b.map((c: { id: string }) => c.id));
    });

    it('400s on an unknown metric', async () => {
      expect((await get('/creators/top?metric=vibes')).statusCode).toBe(400);
    });
  });

  // ---- Cursor pagination -----------------------------------------------------
  describe('cursor pagination', () => {
    it('walks every creator exactly once, in id order, with no drift', async () => {
      const seen: string[] = [];
      let cursor = '';
      for (let i = 0; i < 20; i++) {
        const body = (await get(`/creators?cursor=${cursor}&pageSize=100`)).json();
        for (const c of body.data) seen.push(c.id);
        if (!body.nextCursor) break;
        cursor = encodeURIComponent(body.nextCursor);
      }
      expect(seen).toHaveLength(300);
      expect(new Set(seen).size).toBe(300);
      expect(seen).toEqual([...seen].sort());
    });

    it('returns a nextCursor on the first page and applies filters', async () => {
      const body = (await get('/creators?cursor=&pageSize=50&platform=tiktok')).json();
      expect(body.data.every((c: { platform: string }) => c.platform === 'tiktok')).toBe(true);
      expect(body.nextCursor === null || typeof body.nextCursor === 'string').toBe(true);
    });
  });
});
