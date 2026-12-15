-- Videos for news articles.
-- The desktop app compresses each video to a small web MP4 (H.264/AAC, ≤720p, ~1 Mbps)
-- and uploads it to the same "news-photos" bucket, under the uploader's own folder:
--   <user id>/<year>/<month>/<day>/<random>.mp4
-- The existing storage policies already cover these files:
--   "Media upload news photos": members upload into their own folder.
--   "Media delete news photos": only teachers can delete.
-- The app deletes the files when a teacher deletes the article or removes a video.

alter table public.news_articles
  add column if not exists videos text[] not null default '{}';

-- Allow MP4 if the bucket is limited to certain file types (null already allows everything),
-- and keep each file under 50 MB (the app keeps videos under 45 MB).
update storage.buckets
set allowed_mime_types = array_append(allowed_mime_types, 'video/mp4')
where id = 'news-photos'
  and allowed_mime_types is not null
  and not ('video/mp4' = any (allowed_mime_types));

update storage.buckets
set file_size_limit = 52428800
where id = 'news-photos'
  and (file_size_limit is null or file_size_limit < 52428800);
