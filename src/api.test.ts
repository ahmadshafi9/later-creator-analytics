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
});
