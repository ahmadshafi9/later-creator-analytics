/**
 * Query validation. Every 400 in the API originates from one of these schemas,
 * so the error shape is consistent and no handler validates by hand.
 */

import { z } from 'zod';

/** Rejects "banana" and "" but accepts "25". Plain z.coerce would turn "" into 0. */
const intParam = (name: string) =>
  z
    .string()
    .regex(/^-?\d+$/, `${name} must be an integer`)
    .transform(Number);

export const listCreatorsQuery = z.object({
  platform: z
    .enum(['instagram', 'tiktok', 'youtube'], {
      message: 'platform must be one of: instagram, tiktok, youtube',
    })
    .optional(),

  minFollowers: intParam('minFollowers')
    .refine((n) => n >= 0, 'minFollowers must be zero or greater')
    .optional(),

  sort: z
    .enum(['handle', 'followers', 'engagementRate', 'postCount'], {
      message: 'sort must be one of: handle, followers, engagementRate, postCount',
    })
    .default('handle'),

  dir: z.enum(['asc', 'desc'], { message: 'dir must be asc or desc' }).default('asc'),

  page: intParam('page')
    .refine((n) => n >= 1, 'page must be 1 or greater')
    .default(1),

  // Capped, not rejected: the spec says pageSize is capped at 100.
  pageSize: intParam('pageSize')
    .refine((n) => n >= 1, 'pageSize must be 1 or greater')
    .transform((n) => Math.min(n, 100))
    .default(25),

  // Presence switches /creators into keyset mode (ordered by id). Empty string
  // starts at the first page; thereafter pass the nextCursor from the response.
  cursor: z
    .string()
    .regex(/^[A-Za-z0-9_\-=]*$/, 'cursor must be a base64url token')
    .optional(),
});

export const paginationQuery = z.object({
  page: intParam('page').refine((n) => n >= 1, 'page must be 1 or greater').default(1),
  pageSize: intParam('pageSize')
    .refine((n) => n >= 1, 'pageSize must be 1 or greater')
    .transform((n) => Math.min(n, 100))
    .default(25),
});

/** A calendar date, e.g. 2026-07-01. Rejects malformed and impossible dates. */
const dateParam = (name: string) =>
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, `${name} must be a date in YYYY-MM-DD form`)
    .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), `${name} must be a valid date`);

export const timeseriesQuery = z
  .object({
    from: dateParam('from'),
    to: dateParam('to'),
    bucket: z.enum(['day', 'week'], { message: 'bucket must be day or week' }).default('day'),
  })
  // YYYY-MM-DD sorts lexically the same as chronologically, so a string compare is safe.
  .refine((q) => q.from <= q.to, { message: 'from must be on or before to', path: ['from'] });

export const topQuery = z.object({
  metric: z
    .enum(['engagementRate', 'totalEngagements', 'postCount', 'followers'], {
      message: 'metric must be one of: engagementRate, totalEngagements, postCount, followers',
    })
    .default('engagementRate'),
  limit: intParam('limit')
    .refine((n) => n >= 1, 'limit must be 1 or greater')
    .transform((n) => Math.min(n, 100))
    .default(10),
  // A creator must have at least this many posts to be ranked. See DECISIONS.md.
  minPosts: intParam('minPosts').refine((n) => n >= 0, 'minPosts must be zero or greater').default(1),
});

export type ListCreatorsQuery = z.infer<typeof listCreatorsQuery>;
export type PaginationQuery = z.infer<typeof paginationQuery>;
export type TimeseriesQuery = z.infer<typeof timeseriesQuery>;
export type TopQuery = z.infer<typeof topQuery>;
