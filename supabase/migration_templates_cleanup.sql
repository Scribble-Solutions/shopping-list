-- ShoppingList migration: 3-day cleanup of crossed-off items + named, shareable templates.
-- Non-destructive: adds one nullable column, one table, and new/updated functions.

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

-- 2) Templates
create table if not exists public.sl_templates (
  id uuid primary key default gen_random_uuid(),
  share_token text unique not null,
  name text not null check (char_length(name) between 1 and 80),
  payload jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.sl_templates enable row level security;
revoke all on public.sl_templates from anon, authenticated;

-- Validate + normalise a template payload:
-- { "stores": [ { "name": "Costco", "items": ["Milk", ...] }, ... ] }
create or replace function public.sl_clean_template_payload(p_payload jsonb) returns jsonb
language plpgsql immutable set search_path = public as $$
declare v_store jsonb; v_item jsonb; v_name text; v_items jsonb; v_out jsonb := '[]'::jsonb;
        v_seen text[] := '{}'; v_seen_items text[]; v_count int := 0;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' or jsonb_typeof(p_payload->'stores') <> 'array' then
    raise exception 'TEMPLATE_EMPTY' using errcode = '22023';
  end if;
  for v_store in select * from jsonb_array_elements(p_payload->'stores') loop
    if jsonb_typeof(v_store) <> 'object' then continue; end if;
    if btrim(coalesce(v_store->>'name', '')) = '' then continue; end if;
    v_name := public.sl_clean_name(v_store->>'name', 60);
    if lower(v_name) = any(v_seen) then continue; end if;
    if coalesce(array_length(v_seen, 1), 0) >= 50 then exit; end if;
    v_seen := v_seen || lower(v_name);
    v_items := '[]'::jsonb;
    v_seen_items := '{}';
    if jsonb_typeof(v_store->'items') = 'array' then
      for v_item in select * from jsonb_array_elements(v_store->'items') loop
        if jsonb_typeof(v_item) = 'string' and btrim(v_item #>> '{}') <> '' then
          if lower(public.sl_clean_name(v_item #>> '{}', 120)) = any(v_seen_items) then continue; end if;
          if v_count >= 1000 then exit; end if;
          v_seen_items := v_seen_items || lower(public.sl_clean_name(v_item #>> '{}', 120));
          v_items := v_items || to_jsonb(public.sl_clean_name(v_item #>> '{}', 120));
          v_count := v_count + 1;
        end if;
      end loop;
    end if;
    v_out := v_out || jsonb_build_array(jsonb_build_object('name', v_name, 'items', v_items));
  end loop;
  if jsonb_array_length(v_out) = 0 then
    raise exception 'TEMPLATE_EMPTY' using errcode = '22023';
  end if;
  return jsonb_build_object('stores', v_out);
end
$$;

create or replace function public.sl_create_template(p_name text, p_payload jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_row public.sl_templates;
begin
  if (select count(*) from public.sl_templates where created_at > now() - interval '1 hour') > 500 then
    raise exception 'TRY_LATER' using errcode = '54000';
  end if;
  insert into public.sl_templates(share_token, name, payload)
  values (public.sl_new_token(), public.sl_clean_name(p_name, 80), public.sl_clean_template_payload(p_payload))
  returning * into v_row;
  return jsonb_build_object('id', v_row.id, 'share_token', v_row.share_token, 'name', v_row.name,
                            'payload', v_row.payload, 'created_at', v_row.created_at);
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
                            'payload', v_row.payload, 'created_at', v_row.created_at);
end
$$;

-- Prepopulate a board from a template. Stores matched by name (case-insensitive);
-- missing stores are added; items already on that store's To Buy list are skipped;
-- an item that is crossed off on that store is put back on the To Buy list.
create or replace function public.sl_apply_template(p_board_token text, p_template_token text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare r record; t public.sl_templates; v_store jsonb; v_item jsonb; v_store_id uuid; v_name text;
        v_existing uuid; v_existing_checked boolean; v_added int := 0; v_new_stores int := 0;
begin
  r := public.sl_resolve(p_board_token);
  if p_template_token is null or char_length(p_template_token) < 16 or char_length(p_template_token) > 64 then
    raise exception 'TEMPLATE_NOT_FOUND' using errcode = 'P0002';
  end if;
  select * into t from public.sl_templates where share_token = p_template_token;
  if t.id is null then
    raise exception 'TEMPLATE_NOT_FOUND' using errcode = 'P0002';
  end if;
  perform public.sl_purge_old_checked(r.board_id);

  for v_store in select * from jsonb_array_elements(t.payload->'stores') loop
    v_store_id := null;
    select s.id into v_store_id from public.sl_stores s
     where s.board_id = r.board_id and lower(s.name) = lower(v_store->>'name')
     order by s.position, s.created_at limit 1;
    if v_store_id is null then
      if (select count(*) from public.sl_stores where board_id = r.board_id) >= 50 then continue; end if;
      insert into public.sl_stores(board_id, name, share_token, position)
      values (r.board_id, v_store->>'name', public.sl_new_token(),
              coalesce((select max(position) + 1 from public.sl_stores where board_id = r.board_id), 0))
      returning id into v_store_id;
      v_new_stores := v_new_stores + 1;
    end if;
    -- A single-store share link may only add items to its own store.
    if r.scope = 'store' and v_store_id <> r.store_id then continue; end if;

    for v_item in select * from jsonb_array_elements(coalesce(v_store->'items', '[]'::jsonb)) loop
      v_name := v_item #>> '{}';
      v_existing := null;
      select i.id, i.checked into v_existing, v_existing_checked from public.sl_items i
       where i.store_id = v_store_id and lower(i.name) = lower(v_name)
       order by i.checked, i.created_at limit 1;
      if v_existing is not null then
        if v_existing_checked then
          update public.sl_items set checked = false, checked_at = null, updated_at = now() where id = v_existing;
          v_added := v_added + 1;
        end if;
        continue;
      end if;
      if (select count(*) from public.sl_items where store_id = v_store_id) >= 500 then continue; end if;
      insert into public.sl_items(board_id, store_id, name, position)
      values (r.board_id, v_store_id, v_name,
              coalesce((select max(position) + 1 from public.sl_items where store_id = v_store_id), 0));
      v_added := v_added + 1;
    end loop;
  end loop;

  -- Make sure everyone on the list hears about it, even if only stores were added
  -- (store/item triggers already ping; this covers the "nothing changed" case harmlessly skipped).
  return public.sl_snapshot(r.board_id, r.store_id, r.scope)
         || jsonb_build_object('applied_items', v_added, 'applied_stores', v_new_stores);
end
$$;

revoke all on function public.sl_purge_old_checked(uuid), public.sl_clean_template_payload(jsonb) from public, anon, authenticated;
revoke all on function public.sl_create_template(text, jsonb), public.sl_get_template(text), public.sl_apply_template(text, text) from public;
grant execute on function public.sl_create_template(text, jsonb), public.sl_get_template(text), public.sl_apply_template(text, text) to anon, authenticated;
