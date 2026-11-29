-- Admin "Users" tab: list admins and let admins add/remove admins (not themselves).
create or replace function public.offer_list_admins()
returns table (email text, has_account boolean, confirmed boolean, last_sign_in_at timestamptz, added_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_offer_admin() then raise exception 'not allowed'; end if;
  return query
    select a.email, u.id is not null, u.email_confirmed_at is not null, u.last_sign_in_at, a.created_at
    from public.offer_admins a left join auth.users u on lower(u.email) = a.email
    order by a.created_at;
end $$;
revoke all on function public.offer_list_admins() from public, anon;
grant execute on function public.offer_list_admins() to authenticated;

create policy offer_admins_insert on public.offer_admins for insert to authenticated with check (public.is_offer_admin());
create policy offer_admins_delete on public.offer_admins for delete to authenticated
  using (public.is_offer_admin() and email <> lower(coalesce(auth.jwt()->>'email', '')));
grant insert, delete on public.offer_admins to authenticated;
