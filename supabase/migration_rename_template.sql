-- ShoppingList migration: rename a template.
-- Adds sl_rename_template(p_token, p_name), which changes the name of the template
-- whose share link token is p_token. Anyone holding the template's share link can
-- rename it (same access model as the other template functions).
-- Idempotent: safe to run more than once. Run in the Supabase SQL Editor.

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

revoke all on function public.sl_rename_template(text, text) from public;
grant execute on function public.sl_rename_template(text, text) to anon, authenticated;
