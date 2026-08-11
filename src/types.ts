export type Platform = 'instagram' | 'tiktok' | 'youtube';

export interface Creator {
  id: string;
  handle: string;
  display_name: string;
  platform: Platform;
  niche: string;
  country: string;
  follower_count: number | null;
  verified: boolean;
  created_at: string;
}

export interface Post {
  post_id: string;
  creator_id: string;
  platform: Platform;
  media_type: string;
  caption: string;
  published_at: string;
  fetched_at: string;
  likes: number | null;
  comments: number | null;
  saves: number | null;
  shares: number | null;
  video_views: number | null;
  follower_count_at_post: number | null;
  deleted_at: string | null;
}

export interface CreatorStats {
  postCount: number;
  totalEngagements: number;
  engagementRate: number | null;
}
