ALTER TABLE social_channels
  ADD COLUMN monitor_comments boolean NOT NULL DEFAULT false,
  ADD COLUMN monitor_mentions boolean NOT NULL DEFAULT false,
  ADD COLUMN monitor_weekly_insights boolean NOT NULL DEFAULT false,
  ADD COLUMN allow_schedule_posts boolean NOT NULL DEFAULT true;

GRANT UPDATE (
  monitor_comments,
  monitor_mentions,
  monitor_weekly_insights,
  allow_schedule_posts
) ON social_channels TO nacel_app;
