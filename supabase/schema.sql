-- ShoppingList: schema + token-scoped RPCs.
-- Access model: no login. Anyone holding a board token (full board) or a store
-- share token (single store) can read/write only that board / store, via the
-- SECURITY DEFINER functions below. Tables have RLS enabled with NO policies and
-- privileges revoked from anon/authenticated, so nobody can read or list tables directly.
-- Live updates: triggers broadcast a small "changed" ping on the public channel
-- 'board:<board id>'. Clients then re-fetch through the RPCs.

create extension if not exists pgcrypto;

create table if not exists public.sl_boards (
  id uuid primary key default gen_random_uuid(),
  token text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists public.sl_stores (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references public.sl_boards(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  share_token text not null unique,
  position integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists sl_stores_board_idx on public.sl_stores(board_id);

create table if not exists public.sl_items (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references public.sl_boards(id) on delete cascade,
  store_id uuid not null references public.sl_stores(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  checked boolean not null default false,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists sl_items_store_idx on public.sl_items(store_id);
create index if not exists sl_items_board_idx on public.sl_items(board_id);

alter table public.sl_boards enable row level security;
alter table public.sl_stores enable row level security;
alter table public.sl_items enable row level security;
revoke all on public.sl_boards, public.sl_stores, public.sl_items from anon, authenticated;

-- 24-char URL-safe crypto-random token (~144 bits)
create or replace function public.sl_new_token() returns text
language sql volatile set search_path = public, extensions as $$
  select substr(replace(translate(encode(gen_random_bytes(18), 'base64'), '+/', '-_'), '=', ''), 1, 24)
$$;

-- Resolve an access token (board token OR store share token).
create or replace function public.sl_resolve(p_token text, out board_id uuid, out store_id uuid, out scope text)
language plpgsql stable security definer set search_path = public as $$
begin
  if p_token is null or char_length(p_token) < 16 or char_length(p_token) > 64 then
    raise exception 'LIST_NOT_FOUND' using errcode = 'P0002';
  end if;
  select b.id into board_id from public.sl_boards b where b.token = p_token;
  if board_id is not null then
    scope := 'board';
    store_id := null;
    return;
  end if;
  select s.board_id, s.id into board_id, store_id from public.sl_stores s where s.share_token = p_token;
  if board_id is not null then
    scope := 'store';
    return;
  end if;
  raise exception 'LIST_NOT_FOUND' using errcode = 'P0002';
end
$$;

create or replace function public.sl_snapshot(p_board uuid, p_store uuid, p_scope text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'scope', p_scope,
    'board_id', p_board,
    'board_token', case when p_scope = 'board' then (select token from public.sl_boards where id = p_board) end,
    'focus_store_id', p_store,
    'stores', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'name', s.name,
        'share_token', case when p_scope = 'board' or s.id = p_store then s.share_token end,
        'position', s.position
      ) order by s.position, s.created_at)
      from public.sl_stores s where s.board_id = p_board
    ), '[]'::jsonb),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', i.id, 'store_id', i.store_id, 'name', i.name, 'checked', i.checked,
        'position', i.position, 'created_at', i.created_at
      ) order by i.checked, i.position, i.created_at)
      from public.sl_items i
      where i.board_id = p_board and (p_store is null or i.store_id = p_store)
    ), '[]'::jsonb)
  )
$$;

create or replace function public.sl_clean_name(p_name text, p_max int) returns text
language plpgsql immutable as $$
declare v text;
begin
  v := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  if v = '' then raise exception 'NAME_REQUIRED' using errcode = '22023'; end if;
  return left(v, p_max);
end
$$;

-- Create a new board with optional starter stores.
create or replace function public.sl_create_board(p_store_names text[] default '{}') returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_board uuid; v_token text; v_name text; v_pos int := 0;
begin
  -- basic abuse guard
  if (select count(*) from public.sl_boards where created_at > now() - interval '1 hour') > 500 then
    raise exception 'TRY_LATER' using errcode = '54000';
  end if;
  v_token := public.sl_new_token();
  insert into public.sl_boards(token) values (v_token) returning id into v_board;
  foreach v_name in array coalesce(p_store_names, '{}') loop
    if btrim(coalesce(v_name, '')) <> '' and v_pos < 20 then
      insert into public.sl_stores(board_id, name, share_token, position)
      values (v_board, public.sl_clean_name(v_name, 60), public.sl_new_token(), v_pos);
      v_pos := v_pos + 1;
    end if;
  end loop;
  return public.sl_snapshot(v_board, null, 'board');
end
$$;

create or replace function public.sl_get(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r record;
begin
  r := public.sl_resolve(p_token);
  return public.sl_snapshot(r.board_id, r.store_id, r.scope);
end
$$;

create or replace function public.sl_add_store(p_token text, p_name text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare r record; v_id uuid;
begin
  r := public.sl_resolve(p_token);
  if (select count(*) from public.sl_stores where board_id = r.board_id) >= 50 then
    raise exception 'TOO_MANY_STORES' using errcode = '54000';
  end if;
  insert into public.sl_stores(board_id, name, share_token, position)
  values (r.board_id, public.sl_clean_name(p_name, 60), public.sl_new_token(),
          coalesce((select max(position) + 1 from public.sl_stores where board_id = r.board_id), 0))
  returning id into v_id;
  return public.sl_snapshot(r.board_id, r.store_id, r.scope) || jsonb_build_object('new_store_id', v_id);
end
$$;

create or replace function public.sl_rename_store(p_token text, p_store_id uuid, p_name text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare r record;
begin
  r := public.sl_resolve(p_token);
  if r.scope <> 'board' then raise exception 'NOT_ALLOWED' using errcode = '42501'; end if;
  update public.sl_stores set name = public.sl_clean_name(p_name, 60)
   where id = p_store_id and board_id = r.board_id;
  return public.sl_snapshot(r.board_id, r.store_id, r.scope);
end
$$;

create or replace function public.sl_delete_store(p_token text, p_store_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare r record;
begin
  r := public.sl_resolve(p_token);
  if r.scope <> 'board' then raise exception 'NOT_ALLOWED' using errcode = '42501'; end if;
  delete from public.sl_stores where id = p_store_id and board_id = r.board_id;
  return public.sl_snapshot(r.board_id, r.store_id, r.scope);
end
$$;

create or replace function public.sl_add_items(p_token text, p_store_id uuid, p_names text[]) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare r record; v_name text; v_pos int;
begin
  r := public.sl_resolve(p_token);
  if r.scope = 'store' and p_store_id <> r.store_id then raise exception 'NOT_ALLOWED' using errcode = '42501'; end if;
  if not exists (select 1 from public.sl_stores where id = p_store_id and board_id = r.board_id) then
    raise exception 'STORE_NOT_FOUND' using errcode = 'P0002';
  end if;
  if (select count(*) from public.sl_items where store_id = p_store_id) >= 500 then
    raise exception 'TOO_MANY_ITEMS' using errcode = '54000';
  end if;
  v_pos := coalesce((select max(position) + 1 from public.sl_items where store_id = p_store_id), 0);
  foreach v_name in array coalesce(p_names, '{}') loop
    if btrim(coalesce(v_name, '')) <> '' then
      insert into public.sl_items(board_id, store_id, name, position)
      values (r.board_id, p_store_id, public.sl_clean_name(v_name, 120), v_pos);
      v_pos := v_pos + 1;
    end if;
  end loop;
  return public.sl_snapshot(r.board_id, r.store_id, r.scope);
end
$$;

create or replace function public.sl_set_checked(p_token text, p_item_id uuid, p_checked boolean) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare r record;
begin
  r := public.sl_resolve(p_token);
  update public.sl_items set checked = coalesce(p_checked, false), updated_at = now()
   where id = p_item_id and board_id = r.board_id and (r.store_id is null or store_id = r.store_id);
  return public.sl_snapshot(r.board_id, r.store_id, r.scope);
end
$$;

create or replace function public.sl_rename_item(p_token text, p_item_id uuid, p_name text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare r record;
begin
  r := public.sl_resolve(p_token);
  update public.sl_items set name = public.sl_clean_name(p_name, 120), updated_at = now()
   where id = p_item_id and board_id = r.board_id and (r.store_id is null or store_id = r.store_id);
  return public.sl_snapshot(r.board_id, r.store_id, r.scope);
end
$$;

create or replace function public.sl_delete_item(p_token text, p_item_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare r record;
begin
  r := public.sl_resolve(p_token);
  delete from public.sl_items
   where id = p_item_id and board_id = r.board_id and (r.store_id is null or store_id = r.store_id);
  return public.sl_snapshot(r.board_id, r.store_id, r.scope);
end
$$;

-- Move an item to another store on the same board. With a store token, only items
-- currently in that store can be moved (to any other store on the board).
create or replace function public.sl_move_item(p_token text, p_item_id uuid, p_to_store_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare r record;
begin
  r := public.sl_resolve(p_token);
  if not exists (select 1 from public.sl_stores where id = p_to_store_id and board_id = r.board_id) then
    raise exception 'STORE_NOT_FOUND' using errcode = 'P0002';
  end if;
  update public.sl_items
     set store_id = p_to_store_id, updated_at = now(),
         position = coalesce((select max(position) + 1 from public.sl_items where store_id = p_to_store_id), 0)
   where id = p_item_id and board_id = r.board_id and (r.store_id is null or store_id = r.store_id);
  return public.sl_snapshot(r.board_id, r.store_id, r.scope);
end
$$;

create or replace function public.sl_clear_checked(p_token text, p_store_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare r record;
begin
  r := public.sl_resolve(p_token);
  if r.scope = 'store' and p_store_id <> r.store_id then raise exception 'NOT_ALLOWED' using errcode = '42501'; end if;
  delete from public.sl_items where store_id = p_store_id and board_id = r.board_id and checked;
  return public.sl_snapshot(r.board_id, r.store_id, r.scope);
end
$$;

-- Live updates: ping channel 'board:<board_id>' (payload carries no list content).
create or replace function public.sl_notify() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_board uuid;
begin
  if tg_table_name = 'sl_boards' then
    v_board := coalesce(new.id, old.id);
  else
    v_board := coalesce(new.board_id, old.board_id);
  end if;
  begin
    perform realtime.send(jsonb_build_object('table', tg_table_name, 'op', tg_op), 'changed', 'board:' || v_board::text, false);
  exception when others then
    null; -- never block writes if realtime is unavailable
  end;
  return null;
end
$$;

drop trigger if exists sl_stores_notify on public.sl_stores;
create trigger sl_stores_notify after insert or update or delete on public.sl_stores
  for each row execute function public.sl_notify();
drop trigger if exists sl_items_notify on public.sl_items;
create trigger sl_items_notify after insert or update or delete on public.sl_items
  for each row execute function public.sl_notify();

-- Permissions: only the RPCs are callable by anonymous clients.
revoke all on function public.sl_new_token(), public.sl_resolve(text), public.sl_snapshot(uuid, uuid, text),
  public.sl_clean_name(text, int), public.sl_notify() from public, anon, authenticated;

do $$
declare f text;
begin
  foreach f in array array[
    'public.sl_create_board(text[])', 'public.sl_get(text)', 'public.sl_add_store(text, text)',
    'public.sl_rename_store(text, uuid, text)', 'public.sl_delete_store(text, uuid)',
    'public.sl_add_items(text, uuid, text[])', 'public.sl_set_checked(text, uuid, boolean)',
    'public.sl_rename_item(text, uuid, text)', 'public.sl_delete_item(text, uuid)',
    'public.sl_move_item(text, uuid, uuid)', 'public.sl_clear_checked(text, uuid)'
  ] loop
    execute 'revoke all on function ' || f || ' from public';
    execute 'grant execute on function ' || f || ' to anon, authenticated';
  end loop;
end
$$;
