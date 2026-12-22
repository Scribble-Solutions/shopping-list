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


-- ============================================================
-- Migration: 3-day cleanup of crossed-off items + store-independent templates
-- ============================================================
-- ShoppingList migration: 3-day cleanup of crossed-off items + named, shareable,
-- STORE-INDEPENDENT templates (a template is just a flat list of item names).
-- Idempotent and non-destructive: safe on a fresh schema.sql DB, on a DB that never
-- ran the earlier templates migration, and on a DB that already has the earlier
-- store-grouped templates table (its rows are flattened into item lists).

-- 1) When was an item crossed off?
alter table public.sl_items add column if not exists checked_at timestamptz;
update public.sl_items
   set checked_at = coalesce(checked_at, created_at, now())
 where checked = true and checked_at is null;
create index if not exists sl_items_checked_at_idx on public.sl_items(board_id, checked_at) where checked;

-- Permanently delete items crossed off more than 3 days ago (per board, on read).
create or replace function public.sl_purge_old_checked(p_board uuid) returns void
language sql volatile security definer set search_path = public as $$
  delete from public.sl_items
   where board_id = p_board
     and checked = true
     and checked_at is not null
     and checked_at < now() - interval '3 days';
$$;

create or replace function public.sl_set_checked(p_token text, p_item_id uuid, p_checked boolean) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare r record;
begin
  r := public.sl_resolve(p_token);
  update public.sl_items
     set checked = coalesce(p_checked, false),
         checked_at = case
           when coalesce(p_checked, false) then (case when checked then coalesce(checked_at, now()) else now() end)
           else null end,
         updated_at = now()
   where id = p_item_id and board_id = r.board_id and (r.store_id is null or store_id = r.store_id);
  return public.sl_snapshot(r.board_id, r.store_id, r.scope);
end
$$;

-- sl_get now also runs the 3-day cleanup for that board (free, no cron needed).
create or replace function public.sl_get(p_token text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare r record;
begin
  r := public.sl_resolve(p_token);
  perform public.sl_purge_old_checked(r.board_id);
  return public.sl_snapshot(r.board_id, r.store_id, r.scope);
end
$$;

-- 2) Templates: { id, share_token, name, items: ["Turkey", "Potatoes", ...], created_at }
create table if not exists public.sl_templates (
  id uuid primary key default gen_random_uuid(),
  share_token text unique not null,
  name text not null check (char_length(name) between 1 and 80),
  items jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.sl_templates add column if not exists items jsonb;
alter table public.sl_templates enable row level security;
revoke all on public.sl_templates from anon, authenticated;

-- Validate + normalise a template item list: a JSON array of strings ->
-- trimmed, whitespace-collapsed, blanks removed, de-duplicated case-insensitively
-- (first spelling kept), at most 1000 items.
create or replace function public.sl_clean_template_items(p_items jsonb) returns jsonb
language plpgsql immutable set search_path = public as $$
declare v_item jsonb; v_name text; v_out jsonb := '[]'::jsonb; v_seen text[] := '{}';
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'TEMPLATE_EMPTY' using errcode = '22023';
  end if;
  for v_item in select * from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_item) <> 'string' or btrim(v_item #>> '{}') = '' then continue; end if;
    v_name := public.sl_clean_name(v_item #>> '{}', 120);
    if lower(v_name) = any(v_seen) then continue; end if;
    if coalesce(array_length(v_seen, 1), 0) >= 1000 then exit; end if;
    v_seen := v_seen || lower(v_name);
    v_out := v_out || to_jsonb(v_name);
  end loop;
  if jsonb_array_length(v_out) = 0 then
    raise exception 'TEMPLATE_EMPTY' using errcode = '22023';
  end if;
  return v_out;
end
$$;

-- Upgrade path: if the earlier store-grouped "payload" column exists, flatten its
-- items (across all of its stores) into "items", then drop "payload".
do $$
declare v_row record; v_flat jsonb; v_store jsonb;
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'sl_templates' and column_name = 'payload') then
    for v_row in execute 'select id, payload from public.sl_templates where items is null' loop
      v_flat := '[]'::jsonb;
      if jsonb_typeof(v_row.payload) = 'object' and jsonb_typeof(v_row.payload->'stores') = 'array' then
        for v_store in select * from jsonb_array_elements(v_row.payload->'stores') loop
          if jsonb_typeof(v_store->'items') = 'array' then
            v_flat := v_flat || (v_store->'items');
          end if;
        end loop;
      elsif jsonb_typeof(v_row.payload) = 'array' then
        v_flat := v_row.payload;
      end if;
      begin
        v_flat := public.sl_clean_template_items(v_flat);
      exception when others then
        v_flat := '[]'::jsonb;
      end;
      update public.sl_templates set items = v_flat where id = v_row.id;
    end loop;
    alter table public.sl_templates drop column payload;
  end if;
end
$$;
update public.sl_templates set items = '[]'::jsonb where items is null;
alter table public.sl_templates alter column items set default '[]'::jsonb;
alter table public.sl_templates alter column items set not null;

-- Remove the earlier store-grouped helpers/RPCs if they exist. sl_create_template is
-- dropped too because its 2nd parameter is renamed (p_payload -> p_items), which
-- CREATE OR REPLACE cannot do.
drop function if exists public.sl_create_template(text, jsonb);
drop function if exists public.sl_clean_template_payload(jsonb);
drop function if exists public.sl_apply_template(text, text);

create or replace function public.sl_create_template(p_name text, p_items jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_row public.sl_templates;
begin
  if (select count(*) from public.sl_templates where created_at > now() - interval '1 hour') > 500 then
    raise exception 'TRY_LATER' using errcode = '54000';
  end if;
  insert into public.sl_templates(share_token, name, items)
  values (public.sl_new_token(), public.sl_clean_name(p_name, 80), public.sl_clean_template_items(p_items))
  returning * into v_row;
  return jsonb_build_object('id', v_row.id, 'share_token', v_row.share_token, 'name', v_row.name,
                            'items', v_row.items, 'created_at', v_row.created_at);
end
$$;

create or replace function public.sl_get_template(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_row public.sl_templates;
begin
  if p_token is null or char_length(p_token) < 16 or char_length(p_token) > 64 then
    raise exception 'TEMPLATE_NOT_FOUND' using errcode = 'P0002';
  end if;
  select * into v_row from public.sl_templates where share_token = p_token;
  if v_row.id is null then
    raise exception 'TEMPLATE_NOT_FOUND' using errcode = 'P0002';
  end if;
  return jsonb_build_object('id', v_row.id, 'share_token', v_row.share_token, 'name', v_row.name,
                            'items', v_row.items, 'created_at', v_row.created_at);
end
$$;

-- Add a template's items to ONE store.
-- p_token: a full-board token (#/b/..., p_store_id picks the store) OR a
-- single-store token (#/s/..., always its own store; p_store_id may be null or must match).
-- For each template item: if the same name (case-insensitive) is already on that
-- store's To Buy list it is left alone; if it is crossed off there it is put back
-- (checked = false, checked_at = null); otherwise it is added (checked = false).
-- Item inserts/updates fire the sl_items trigger, which broadcasts "changed" on
-- 'board:<board id>'; an explicit ping is also sent so every viewer refreshes.
create or replace function public.sl_apply_template_to_store(p_token text, p_store_id uuid, p_template_token text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare r record; t public.sl_templates; v_store_id uuid; v_item jsonb; v_name text;
        v_existing uuid; v_existing_checked boolean; v_added int := 0; v_restored int := 0;
begin
  r := public.sl_resolve(p_token);
  if r.scope = 'store' then
    if p_store_id is not null and p_store_id <> r.store_id then
      raise exception 'NOT_ALLOWED' using errcode = '42501';
    end if;
    v_store_id := r.store_id;
  else
    v_store_id := p_store_id;
  end if;
  if v_store_id is null or not exists (select 1 from public.sl_stores where id = v_store_id and board_id = r.board_id) then
    raise exception 'STORE_NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_template_token is null or char_length(p_template_token) < 16 or char_length(p_template_token) > 64 then
    raise exception 'TEMPLATE_NOT_FOUND' using errcode = 'P0002';
  end if;
  select * into t from public.sl_templates where share_token = p_template_token;
  if t.id is null then
    raise exception 'TEMPLATE_NOT_FOUND' using errcode = 'P0002';
  end if;
  perform public.sl_purge_old_checked(r.board_id);

  for v_item in select * from jsonb_array_elements(coalesce(t.items, '[]'::jsonb)) loop
    if jsonb_typeof(v_item) <> 'string' then continue; end if;
    v_name := v_item #>> '{}';
    v_existing := null;
    v_existing_checked := null;
    select i.id, i.checked into v_existing, v_existing_checked from public.sl_items i
     where i.store_id = v_store_id and lower(i.name) = lower(v_name)
     order by i.checked, i.created_at limit 1;
    if v_existing is not null then
      if v_existing_checked then
        update public.sl_items set checked = false, checked_at = null, updated_at = now() where id = v_existing;
        v_restored := v_restored + 1;
      end if;
      continue;
    end if;
    if (select count(*) from public.sl_items where store_id = v_store_id) >= 500 then continue; end if;
    insert into public.sl_items(board_id, store_id, name, checked, position)
    values (r.board_id, v_store_id, v_name, false,
            coalesce((select max(position) + 1 from public.sl_items where store_id = v_store_id), 0));
    v_added := v_added + 1;
  end loop;

  begin
    perform realtime.send(jsonb_build_object('table', 'sl_items', 'op', 'TEMPLATE'), 'changed', 'board:' || r.board_id::text, false);
  exception when others then
    null;
  end;

  return public.sl_snapshot(r.board_id, r.store_id, r.scope)
         || jsonb_build_object('applied_items', v_added + v_restored, 'applied_store_id', v_store_id);
end
$$;

-- Rename a template (anyone holding its share link). Name: trimmed, non-empty, max 80 chars.
create or replace function public.sl_rename_template(p_token text, p_name text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_row public.sl_templates;
begin
  if p_token is null or char_length(p_token) < 16 or char_length(p_token) > 64 then
    raise exception 'TEMPLATE_NOT_FOUND' using errcode = 'P0002';
  end if;
  update public.sl_templates
     set name = public.sl_clean_name(p_name, 80)
   where share_token = p_token
  returning * into v_row;
  if v_row.id is null then
    raise exception 'TEMPLATE_NOT_FOUND' using errcode = 'P0002';
  end if;
  return jsonb_build_object('id', v_row.id, 'share_token', v_row.share_token, 'name', v_row.name,
                            'items', v_row.items, 'created_at', v_row.created_at);
end
$$;

revoke all on function public.sl_purge_old_checked(uuid), public.sl_clean_template_items(jsonb) from public, anon, authenticated;
revoke all on function public.sl_create_template(text, jsonb), public.sl_get_template(text),
  public.sl_apply_template_to_store(text, uuid, text) from public;
grant execute on function public.sl_create_template(text, jsonb), public.sl_get_template(text),
  public.sl_apply_template_to_store(text, uuid, text) to anon, authenticated;
revoke all on function public.sl_rename_template(text, text) from public;
grant execute on function public.sl_rename_template(text, text) to anon, authenticated;

-- ============================================================
-- Migration: Preparation / Notes on templates (same as migration_template_notes.sql)
-- ============================================================
-- ShoppingList migration: Preparation / Notes on templates (e.g. recipe steps).
-- Adds sl_templates.notes, returns notes from the template functions, lets
-- sl_create_template accept optional notes, and adds sl_update_template_notes.
-- Anyone holding a template's share link can edit its notes (same access model
-- as renaming a template).
-- Idempotent: safe to run more than once. Run in the Supabase SQL Editor.
-- Backward compatible: older app versions that call sl_create_template(name, items)
-- keep working because p_notes defaults to ''.

alter table public.sl_templates add column if not exists notes text;
update public.sl_templates set notes = '' where notes is null;
alter table public.sl_templates alter column notes set default '';
alter table public.sl_templates alter column notes set not null;

-- Keep line breaks, normalise Windows line endings, trim the ends, max 10,000 chars.
create or replace function public.sl_clean_notes(p_notes text) returns text
language sql immutable set search_path = public as $$
  select left(btrim(replace(replace(coalesce(p_notes, ''), E'\r\n', E'\n'), E'\r', E'\n')), 10000)
$$;

-- Replace the 2-argument creator with one that also accepts optional notes.
drop function if exists public.sl_create_template(text, jsonb);

create or replace function public.sl_create_template(p_name text, p_items jsonb, p_notes text default '') returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_row public.sl_templates;
begin
  if (select count(*) from public.sl_templates where created_at > now() - interval '1 hour') > 500 then
    raise exception 'TRY_LATER' using errcode = '54000';
  end if;
  insert into public.sl_templates(share_token, name, items, notes)
  values (public.sl_new_token(), public.sl_clean_name(p_name, 80), public.sl_clean_template_items(p_items),
          public.sl_clean_notes(p_notes))
  returning * into v_row;
  return jsonb_build_object('id', v_row.id, 'share_token', v_row.share_token, 'name', v_row.name,
                            'items', v_row.items, 'notes', v_row.notes, 'created_at', v_row.created_at);
end
$$;

create or replace function public.sl_get_template(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_row public.sl_templates;
begin
  if p_token is null or char_length(p_token) < 16 or char_length(p_token) > 64 then
    raise exception 'TEMPLATE_NOT_FOUND' using errcode = 'P0002';
  end if;
  select * into v_row from public.sl_templates where share_token = p_token;
  if v_row.id is null then
    raise exception 'TEMPLATE_NOT_FOUND' using errcode = 'P0002';
  end if;
  return jsonb_build_object('id', v_row.id, 'share_token', v_row.share_token, 'name', v_row.name,
                            'items', v_row.items, 'notes', v_row.notes, 'created_at', v_row.created_at);
end
$$;

create or replace function public.sl_rename_template(p_token text, p_name text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_row public.sl_templates;
begin
  if p_token is null or char_length(p_token) < 16 or char_length(p_token) > 64 then
    raise exception 'TEMPLATE_NOT_FOUND' using errcode = 'P0002';
  end if;
  update public.sl_templates
     set name = public.sl_clean_name(p_name, 80)
   where share_token = p_token
  returning * into v_row;
  if v_row.id is null then
    raise exception 'TEMPLATE_NOT_FOUND' using errcode = 'P0002';
  end if;
  return jsonb_build_object('id', v_row.id, 'share_token', v_row.share_token, 'name', v_row.name,
                            'items', v_row.items, 'notes', v_row.notes, 'created_at', v_row.created_at);
end
$$;

create or replace function public.sl_update_template_notes(p_token text, p_notes text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_row public.sl_templates;
begin
  if p_token is null or char_length(p_token) < 16 or char_length(p_token) > 64 then
    raise exception 'TEMPLATE_NOT_FOUND' using errcode = 'P0002';
  end if;
  if char_length(coalesce(p_notes, '')) > 10000 then
    raise exception 'NOTES_TOO_LONG' using errcode = '22023';
  end if;
  update public.sl_templates
     set notes = public.sl_clean_notes(p_notes)
   where share_token = p_token
  returning * into v_row;
  if v_row.id is null then
    raise exception 'TEMPLATE_NOT_FOUND' using errcode = 'P0002';
  end if;
  return jsonb_build_object('id', v_row.id, 'share_token', v_row.share_token, 'name', v_row.name,
                            'items', v_row.items, 'notes', v_row.notes, 'created_at', v_row.created_at);
end
$$;

revoke all on function public.sl_clean_notes(text) from public, anon, authenticated;
revoke all on function public.sl_create_template(text, jsonb, text), public.sl_get_template(text),
  public.sl_rename_template(text, text), public.sl_update_template_notes(text, text) from public;
grant execute on function public.sl_create_template(text, jsonb, text), public.sl_get_template(text),
  public.sl_rename_template(text, text), public.sl_update_template_notes(text, text) to anon, authenticated;
