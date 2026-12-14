-- FieldTrack: run once in Supabase → SQL Editor → New query → Run.
-- Creates the sightings table. Row-level security means a signed-in user can
-- only read and write their own rows, and nobody can read anything without
-- signing in, even though the app's key is public in the GitHub repo.

create table public.sightings (
  id           uuid primary key,              -- generated on the phone, so retries never duplicate
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  observed_at  timestamptz not null,
  lat          double precision not null check (lat between -90 and 90),
  lon          double precision not null check (lon between -180 and 180),
  accuracy_m   integer,
  species      text not null,
  tag          text not null default '',
  count        integer not null check (count >= 1),
  notes        text not null default '',
  deleted      boolean not null default false, -- deletions are kept as a record, not erased
  received_at  timestamptz not null default now()
);

create index sightings_user_observed on public.sightings (user_id, observed_at);

alter table public.sightings enable row level security;

grant select, insert, update on public.sightings to authenticated;

create policy "Own rows: read" on public.sightings
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy "Own rows: add" on public.sightings
  for insert to authenticated
  with check (user_id = (select auth.uid()));

create policy "Own rows: update" on public.sightings
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- No delete policy on purpose: the app marks rows deleted = true instead.
-- To see only current sightings:  select * from sightings where not deleted;
