-- KnightsWatch Premium: cache of finished Game Reviews.
-- Run this once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- It is safe to run again.

create table if not exists public.analyzed_games (
  user_id    uuid not null references auth.users (id) on delete cascade,
  pgn_hash   text not null,                               -- hash of the pasted PGN
  analysis   jsonb not null,                              -- the review report
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, pgn_hash)
);

-- A user can look up their own reviews quickly.
create index if not exists analyzed_games_user_updated
  on public.analyzed_games (user_id, updated_at desc);

-- Signed-in users need table rights before the policies can allow rows.
-- Without these grants PostgREST answers 42501 "permission denied for table".
grant select, insert, update, delete on public.analyzed_games to authenticated;

-- Each user can see and change only their own rows.
alter table public.analyzed_games enable row level security;

drop policy if exists "player reads own reviews" on public.analyzed_games;
create policy "player reads own reviews"
  on public.analyzed_games for select
  using (auth.uid() = user_id);

drop policy if exists "player inserts own reviews" on public.analyzed_games;
create policy "player inserts own reviews"
  on public.analyzed_games for insert
  with check (auth.uid() = user_id);

drop policy if exists "player updates own reviews" on public.analyzed_games;
create policy "player updates own reviews"
  on public.analyzed_games for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "player deletes own reviews" on public.analyzed_games;
create policy "player deletes own reviews"
  on public.analyzed_games for delete
  using (auth.uid() = user_id);

-- Keep updated_at honest even when the app sends its own value.
create or replace function public.touch_analyzed_games()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists analyzed_games_touch on public.analyzed_games;
create trigger analyzed_games_touch
  before insert or update on public.analyzed_games
  for each row execute function public.touch_analyzed_games();
