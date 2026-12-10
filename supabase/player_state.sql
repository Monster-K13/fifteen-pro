-- KnightsWatch Premium: save each player's progress to their account.
-- Run this once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- It is safe to run again.

create table if not exists public.player_state (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  stats      jsonb not null default '{}'::jsonb,  -- { streak, total, best }
  daily      jsonb not null default '{}'::jsonb,  -- { date, puzzles, solved, current, completed }
  lessons    jsonb not null default '{}'::jsonb,  -- { "legendIndex-lessonIndex": true }
  updated_at timestamptz not null default now()
);

-- Each user can see and change only their own row.
alter table public.player_state enable row level security;

drop policy if exists "player reads own progress" on public.player_state;
create policy "player reads own progress"
  on public.player_state for select
  using (auth.uid() = user_id);

drop policy if exists "player inserts own progress" on public.player_state;
create policy "player inserts own progress"
  on public.player_state for insert
  with check (auth.uid() = user_id);

drop policy if exists "player updates own progress" on public.player_state;
create policy "player updates own progress"
  on public.player_state for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Keep updated_at honest even when the app sends its own value.
create or replace function public.touch_player_state()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists player_state_touch on public.player_state;
create trigger player_state_touch
  before insert or update on public.player_state
  for each row execute function public.touch_player_state();
