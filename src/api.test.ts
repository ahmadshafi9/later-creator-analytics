import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { load } from './load.js';
import { pool, closePool } from './db.js';

// These tests run against a real Postgres. If one isn't reachable (e.g. CI
// without the docker container), the whole suite skips rather than fails.
// Bring one up with:  docker run --name a1-pg -e POSTGRES_PASSWORD=dev -p 5432:5432 -d postgres:16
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

  describe('validation', () => {
    it('rejects an unknown platform with 400', async () => {
      const res = await get('/creators?platform=myspace');
      expect(res.statusCode).toBe(400);
      expect(res.json().details[0].message).toMatch(/platform/);
    });

    it('rejects a negative page with 400', async () => {
      expect((await get('/creators?page=-1')).statusCode).toBe(400);
    });

    it('rejects a non-numeric pageSize with 400', async () => {
      expect((await get('/creators?pageSize=banana')).statusCode).toBe(400);
    });

    it('caps pageSize at 100 rather than rejecting it', async () => {
      const res = await get('/creators?pageSize=500');
      expect(res.statusCode).toBe(200);
      expect(res.json().pageSize).toBe(100);
    });

    it('returns 404 for an unknown creator', async () => {
      expect((await get('/creators/cr_9999')).statusCode).toBe(404);
      expect((await get('/creators/cr_9999/posts')).statusCode).toBe(404);
    });
  });

  describe('real dataset (computed in SQL)', () => {
    it('reports cr_0093 with real counts and a null rate', async () => {
      const body = (await get('/creators/cr_0093')).json();
      expect(body.postCount).toBe(34);
      expect(body.totalEngagements).toBe(31174);
      expect(body.engagementRate).toBeNull();
    });

    it('never emits NaN, Infinity or null-as-undefined', async () => {
      const raw = (await get('/creators?pageSize=100')).body;
      expect(raw).not.toMatch(/NaN|Infinity|undefined/);
    });

    it('sorts nulls last when ranking by engagement rate descending', async () => {
      const rows = (await get('/creators?sort=engagementRate&dir=desc&pageSize=5')).json().data;
      expect(rows.every((r: { engagementRate: number | null }) => r.engagementRate !== null)).toBe(true);
    });

    it('returns posts newest first by instant, not by string', async () => {
      const posts = (await get('/creators/cr_0006/posts?pageSize=100')).json().data;
      const times = posts.map((p: { published_at: string }) => Date.parse(p.published_at));
      expect(times).toEqual([...times].sort((a, b) => b - a));
    });

    it('excludes deleted posts from the listing', async () => {
      const posts = (await get('/creators/cr_0001/posts?pageSize=100')).json().data;
      expect(posts.every((p: { deleted_at: string | null }) => p.deleted_at === null)).toBe(true);
    });

    it('paginates the list with a stable total', async () => {
      const body = (await get('/creators?pageSize=25&page=2')).json();
      expect(body.total).toBe(300);
      expect(body.totalPages).toBe(12);
      expect(body.data).toHaveLength(25);
    });
  });

  describe('timeseries (Level 3)', () => {
    it('404s for an unknown creator', async () => {
      expect((await get('/creators/cr_9999/timeseries?from=2026-07-01&to=2026-07-07')).statusCode).toBe(404);
    });

    it('400s on a bad bucket and on a missing range', async () => {
      expect((await get('/creators/cr_0006/timeseries?from=2026-07-01&to=2026-07-07&bucket=hour')).statusCode).toBe(400);
      expect((await get('/creators/cr_0006/timeseries?from=2026-07-01')).statusCode).toBe(400);
      expect((await get('/creators/cr_0006/timeseries?from=2026-07-08&to=2026-07-01')).statusCode).toBe(400);
    });

    it('includes every day in the range, even days with no posts', async () => {
      const body = (await get('/creators/cr_0006/timeseries?from=2026-07-01&to=2026-07-10&bucket=day')).json();
      expect(body.data).toHaveLength(10); // 10 calendar days, gap-filled
      expect(body.data[0].date).toBe('2026-07-01');
      expect(body.data.at(-1).date).toBe('2026-07-10');
      // Every bucket is a non-negative integer; a chart with missing days is a bug.
      expect(body.data.every((d: { engagements: number }) => Number.isInteger(d.engagements) && d.engagements >= 0)).toBe(true);
      expect(body.data.some((d: { engagements: number }) => d.engagements === 0)).toBe(true);
    });

    it('buckets by week when asked', async () => {
      const body = (await get('/creators/cr_0006/timeseries?from=2026-06-01&to=2026-07-31&bucket=week')).json();
      expect(body.bucket).toBe('week');
      expect(body.data.length).toBeLessThan(20); // weeks, not ~60 days
      expect(body.data.every((d: { engagements: number }) => Number.isInteger(d.engagements))).toBe(true);
    });
  });

  describe('ranking /creators/top (Level 3)', () => {
    it('does not collide with /creators/:id', async () => {
      // 'top' must hit the ranking route, not be looked up as a creator id.
      const res = await get('/creators/top?limit=3');
      expect(res.statusCode).toBe(200);
      expect(res.json().metric).toBe('engagementRate');
    });

    it('ranks by engagementRate desc, excludes null rates, respects limit', async () => {
      const body = (await get('/creators/top?metric=engagementRate&limit=10')).json();
      expect(body.data).toHaveLength(10);
      const rates = body.data.map((c: { engagementRate: number | null }) => c.engagementRate);
      expect(rates.every((r: number | null) => r !== null)).toBe(true);
      expect(rates).toEqual([...rates].sort((a: number, b: number) => b - a));
    });

    it('ranks by a different metric when asked', async () => {
      const body = (await get('/creators/top?metric=postCount&limit=5')).json();
      const counts = body.data.map((c: { postCount: number }) => c.postCount);
      expect(counts).toEqual([...counts].sort((a: number, b: number) => b - a));
    });

    it('minPosts filters out small-sample creators', async () => {
      const body = (await get('/creators/top?metric=engagementRate&minPosts=20&limit=50')).json();
      expect(body.data.every((c: { postCount: number }) => c.postCount >= 20)).toBe(true);
    });

    it('400s on an unknown metric', async () => {
      expect((await get('/creators/top?metric=vibes')).statusCode).toBe(400);
    });
  });

  describe('cursor pagination (Level 3)', () => {
    it('walks every creator exactly once, in id order, with no drift', async () => {
      const seen: string[] = [];
      let cursor = '';
      for (let i = 0; i < 20; i++) {
        const body = (await get(`/creators?cursor=${cursor}&pageSize=100`)).json();
        for (const c of body.data) seen.push(c.id);
        if (!body.nextCursor) break;
        cursor = encodeURIComponent(body.nextCursor);
      }
      expect(seen).toHaveLength(300); // none skipped
      expect(new Set(seen).size).toBe(300); // none returned twice
      expect(seen).toEqual([...seen].sort()); // ordered by id
    });

    it('applies filters in cursor mode and reports a nextCursor field', async () => {
      const body = (await get('/creators?cursor=&pageSize=50&platform=tiktok')).json();
      expect(body.data.every((c: { platform: string }) => c.platform === 'tiktok')).toBe(true);
      expect(body).toHaveProperty('nextCursor');
    });
  });
});
