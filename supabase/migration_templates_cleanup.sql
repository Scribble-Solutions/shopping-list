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

revoke all on function public.sl_purge_old_checked(uuid), public.sl_clean_template_items(jsonb) from public, anon, authenticated;
revoke all on function public.sl_create_template(text, jsonb), public.sl_get_template(text),
  public.sl_apply_template_to_store(text, uuid, text) from public;
grant execute on function public.sl_create_template(text, jsonb), public.sl_get_template(text),
  public.sl_apply_template_to_store(text, uuid, text) to anon, authenticated;
