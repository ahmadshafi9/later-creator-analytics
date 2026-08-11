import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { listCreatorsQuery, paginationQuery, timeseriesQuery, topQuery } from './schemas.js';
import {
  listCreators,
  listCreatorsCursor,
  getCreator,
  getCreatorPosts,
  getCreatorTimeseries,
  topCreators,
} from './repo.js';

/** Throw a 400 the error handler will surface with this message. */
function badRequest(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 400, name: 'Bad Request' });
}

// Timeseries defaults: when from/to are omitted, use the most recent 30 days
// (UTC). The cap stops an unbounded range from generating a huge response.
const DEFAULT_TIMESERIES_DAYS = 30;
const MAX_TIMESERIES_BUCKETS = 1000;

const utcToday = (): string => new Date().toISOString().slice(0, 10);

function shiftDays(date: string, delta: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function bucketCount(from: string, to: string, bucket: 'day' | 'week'): number {
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
  return bucket === 'week' ? Math.ceil(days / 7) + 1 : days;
}

export function buildApp(): FastifyInstance {
  const app = Fastify({ logger: false });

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

  app.get('/creators', async (request) => {
    const q = listCreatorsQuery.parse(request.query);
    // Keyset mode when a cursor is supplied; offset mode otherwise.
    if (q.cursor !== undefined) {
      const { data, nextCursor } = await listCreatorsCursor(q);
      return { data, pageSize: q.pageSize, nextCursor };
    }
    const { data, total } = await listCreators(q);
    return {
      data,
      page: q.page,
      pageSize: q.pageSize,
      total,
      totalPages: Math.ceil(total / q.pageSize),
    };
  });

  // Static route: find-my-way matches this ahead of /creators/:id.
  app.get('/creators/top', async (request) => {
    const q = topQuery.parse(request.query);
    const data = await topCreators(q);
    return { data, metric: q.metric, limit: q.limit, minPosts: q.minPosts };
  });

  app.get<{ Params: { id: string } }>('/creators/:id', async (request, reply) => {
    const row = await getCreator(request.params.id);
    if (!row) {
      return reply.status(404).send({
        error: 'Not Found',
        message: `No creator with id '${request.params.id}'`,
      });
    }
    return row;
  });

  app.get<{ Params: { id: string } }>('/creators/:id/posts', async (request, reply) => {
    const q = paginationQuery.parse(request.query);
    const result = await getCreatorPosts(request.params.id, q);
    if (!result) {
      return reply.status(404).send({
        error: 'Not Found',
        message: `No creator with id '${request.params.id}'`,
      });
    }
    return {
      data: result.data,
      page: q.page,
      pageSize: q.pageSize,
      total: result.total,
      totalPages: Math.ceil(result.total / q.pageSize),
    };
  });

  app.get<{ Params: { id: string } }>('/creators/:id/timeseries', async (request, reply) => {
    const q = timeseriesQuery.parse(request.query);
    // Resolve the range (defaulting to the last 30 days) and guard its size.
    const to = q.to ?? utcToday();
    const from = q.from ?? shiftDays(to, -(DEFAULT_TIMESERIES_DAYS - 1));
    if (from > to) badRequest('from must be on or before to');
    const buckets = bucketCount(from, to, q.bucket);
    if (buckets > MAX_TIMESERIES_BUCKETS) {
      badRequest(
        `range too large: ${buckets} ${q.bucket} buckets requested, maximum is ${MAX_TIMESERIES_BUCKETS}`,
      );
    }

    const series = await getCreatorTimeseries(request.params.id, { from, to, bucket: q.bucket });
    if (!series) {
      return reply.status(404).send({
        error: 'Not Found',
        message: `No creator with id '${request.params.id}'`,
      });
    }
    // Echo the resolved range so the client knows what it actually got.
    return { data: series, from, to, bucket: q.bucket };
  });

  return app;
}
