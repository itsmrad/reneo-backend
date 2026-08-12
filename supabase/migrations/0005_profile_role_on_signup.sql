-- ============================================================================
-- 0005_profile_role_on_signup.sql
-- Reneo — propagate role + display name from Auth metadata into profiles.
-- ----------------------------------------------------------------------------
-- The handle_new_user trigger now reads the seller/customer role from the
-- user's app_metadata (set by the API when creating the user via the admin
-- API). This keeps role assignment server-side and 1:1 with the user.
-- ============================================================================

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_role app_role := 'CUSTOMER';
  v_display text;
begin
  v_display := coalesce(
    new.raw_user_meta_data->>'display_name',
    split_part(coalesce(new.email, ''), '@', 1)
  );
  if (new.raw_app_meta_data->>'role') = 'SELLER' then
    v_role := 'SELLER';
  end if;

  insert into public.profiles (id, role, display_name)
  values (new.id, v_role, nullif(v_display, ''))
  on conflict (id) do update
    set role = v_role,
        display_name = excluded.display_name,
        updated_at = now();
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();