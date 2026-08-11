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
});

export const paginationQuery = z.object({
  page: intParam('page').refine((n) => n >= 1, 'page must be 1 or greater').default(1),
  pageSize: intParam('pageSize')
    .refine((n) => n >= 1, 'pageSize must be 1 or greater')
    .transform((n) => Math.min(n, 100))
    .default(25),
});

export type ListCreatorsQuery = z.infer<typeof listCreatorsQuery>;
export type PaginationQuery = z.infer<typeof paginationQuery>;
