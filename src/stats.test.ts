import { describe, it, expect } from 'vitest';
import { postEngagements, postEngagementRate, computeCreatorStats } from './stats.js';
import type { Post } from './types.js';

/** Minimal valid post; each test overrides only the field under test. */
const post = (over: Partial<Post> = {}): Post => ({
  post_id: 'po_000001',
  creator_id: 'cr_0001',
  platform: 'tiktok',
  media_type: 'image',
  caption: '',
  published_at: '2026-06-01T00:00:00Z',
  fetched_at: '2026-06-02T00:00:00Z',
  likes: 100,
  comments: 10,
  saves: 40,
  shares: 999,
  video_views: null,
  follower_count_at_post: 1000,
  deleted_at: null,
  ...over,
});

describe('postEngagements', () => {
  it('sums likes, comments and saves but never shares', () => {
    expect(postEngagements(post())).toBe(150);
  });

  it('sums the known fields when a metric is null (D1)', () => {
    // 880 comments and 1503 saves are real; only likes is missing.
    expect(postEngagements(post({ likes: null, comments: 880, saves: 1503 }))).toBe(2383);
  });

  it('ignores negative metrics from bad upstream corrections', () => {
    expect(postEngagements(post({ likes: -400 }))).toBe(50);
  });

  it('is zero when every metric is missing', () => {
    expect(postEngagements(post({ likes: null, comments: null, saves: null }))).toBe(0);
  });
});

describe('postEngagementRate', () => {
  it('divides complete engagements by the follower snapshot', () => {
    expect(postEngagementRate(post())).toBeCloseTo(0.15);
  });

  it('is null when the denominator is zero, not Infinity (D2)', () => {
    const rate = postEngagementRate(post({ follower_count_at_post: 0 }));
    expect(rate).toBeNull();
    expect(Number.isFinite(rate as number)).toBe(false);
  });

  it('is null when the denominator is unknown (D2)', () => {
    expect(postEngagementRate(post({ follower_count_at_post: null }))).toBeNull();
  });

  it('is null when a metric is unknown, so a partial sum is never divided (D1)', () => {
    expect(postEngagementRate(post({ likes: null }))).toBeNull();
  });

  it('is null when a metric is negative (D4 treats it like unknown)', () => {
    expect(postEngagementRate(post({ likes: -5 }))).toBeNull();
  });
});

describe('computeCreatorStats', () => {
  it('returns zero counts and a null rate for a creator with no posts (D3)', () => {
    expect(computeCreatorStats([])).toEqual({
      postCount: 0,
      totalEngagements: 0,
      engagementRate: null,
    });
  });

  it('keeps counts but nulls the rate when no post has a usable denominator (D3)', () => {
    // The cr_0093 shape: real posts, real engagement, no denominator anywhere.
    const stats = computeCreatorStats([
      post({ follower_count_at_post: null }),
      post({ follower_count_at_post: null, likes: 200 }),
    ]);
    expect(stats.postCount).toBe(2);
    expect(stats.totalEngagements).toBe(400);
    expect(stats.engagementRate).toBeNull();
  });

  it('averages only the eligible posts, not all posts', () => {
    const stats = computeCreatorStats([
      post({ likes: 100, comments: 0, saves: 0, follower_count_at_post: 1000 }), // 0.1
      post({ likes: 300, comments: 0, saves: 0, follower_count_at_post: 1000 }), // 0.3
      post({ follower_count_at_post: 0 }), // excluded from the mean
    ]);
    expect(stats.postCount).toBe(3);
    expect(stats.engagementRate).toBeCloseTo(0.2); // not 0.1333
  });
});
