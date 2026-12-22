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
