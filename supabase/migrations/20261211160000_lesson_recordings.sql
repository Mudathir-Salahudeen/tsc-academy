-- A link to the class recording (Google Drive or YouTube) for each session.
alter table public.lessons add column if not exists recording_url text;
alter table public.lessons drop constraint if exists lessons_recording_url_https;
alter table public.lessons add constraint lessons_recording_url_https check (recording_url is null or (recording_url ~ '^https://' and length(recording_url) <= 500));
