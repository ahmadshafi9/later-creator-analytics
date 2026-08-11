import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { loadData, type Dataset } from './data.js';
import { listCreatorsQuery, paginationQuery } from './schemas.js';
import { computeCreatorStats } from './stats.js';
import type { Creator, CreatorStats } from './types.js';

type CreatorRow = Creator & CreatorStats;

/** Sorts nulls last in both directions; Postgres puts them first on DESC. */
function compareNullable(a: number | null, b: number | null, dir: 1 | -1): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return (a - b) * dir;
}

export function buildApp(data: Dataset): FastifyInstance {
  const app = Fastify({ logger: false });

  // Stats are computed once at startup; the dataset is immutable at runtime.
  const rows: CreatorRow[] = data.creators.map((creator) => ({
    ...creator,
    ...computeCreatorStats(data.postsByCreator.get(creator.id) ?? []),
  }));

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      return reply.status(400).send({
        error: 'Bad Request',
        message: 'Invalid query parameters',
        details: error.issues.map((i) => ({
          field: i.path.join('.') || '(query)',
          message: i.message,
        })),
      });
    }
    // Fastify types the handler's error as unknown under strict mode.
    const status = (error as { statusCode?: number }).statusCode;
    if (typeof status === 'number' && status < 500) {
      const e = error as Error;
      return reply.status(status).send({ error: e.name, message: e.message });
    }
    _request.log.error(error);
    return reply.status(500).send({ error: 'Internal Server Error' });
  });

  app.get('/creators', (request) => {
    const q = listCreatorsQuery.parse(request.query);

    let filtered = rows;
    if (q.platform) filtered = filtered.filter((r) => r.platform === q.platform);
    if (q.minFollowers !== undefined) {
      const min = q.minFollowers;
      // follower_count is null for one creator: unknown cannot satisfy a bound.
      filtered = filtered.filter((r) => r.follower_count !== null && r.follower_count >= min);
    }

    const dir = q.dir === 'desc' ? -1 : 1;
    const sorted = [...filtered].sort((a, b) => {
      let cmp = 0;
      switch (q.sort) {
        case 'handle':
          cmp = a.handle.trim().toLowerCase().localeCompare(b.handle.trim().toLowerCase()) * dir;
          break;
        case 'followers':
          cmp = compareNullable(a.follower_count, b.follower_count, dir);
          break;
        case 'engagementRate':
          cmp = compareNullable(a.engagementRate, b.engagementRate, dir);
          break;
        case 'postCount':
          cmp = (a.postCount - b.postCount) * dir;
          break;
      }
      // Handles are not unique, so id breaks ties and keeps paging deterministic.
      return cmp !== 0 ? cmp : a.id.localeCompare(b.id);
    });

    const start = (q.page - 1) * q.pageSize;
    return {
      data: sorted.slice(start, start + q.pageSize),
      page: q.page,
      pageSize: q.pageSize,
      total: sorted.length,
      totalPages: Math.ceil(sorted.length / q.pageSize),
    };
  });

  app.get<{ Params: { id: string } }>('/creators/:id', (request, reply) => {
    const row = rows.find((r) => r.id === request.params.id);
    if (!row) {
      return reply.status(404).send({
        error: 'Not Found',
        message: `No creator with id '${request.params.id}'`,
      });
    }
    return row;
  });

  app.get<{ Params: { id: string } }>('/creators/:id/posts', (request, reply) => {
    const { id } = request.params;
    if (!data.creatorsById.has(id)) {
      return reply.status(404).send({ error: 'Not Found', message: `No creator with id '${id}'` });
    }
    const q = paginationQuery.parse(request.query);
    const posts = data.postsByCreator.get(id) ?? []; // already newest-first
    const start = (q.page - 1) * q.pageSize;
    return {
      data: posts.slice(start, start + q.pageSize),
      page: q.page,
      pageSize: q.pageSize,
      total: posts.length,
      totalPages: Math.ceil(posts.length / q.pageSize),
    };
  });

  return app;
}

export { loadData };
