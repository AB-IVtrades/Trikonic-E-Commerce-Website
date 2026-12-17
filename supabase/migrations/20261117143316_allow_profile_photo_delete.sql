create policy "Customers can delete their profile photo"
  on storage.objects for delete to authenticated
  using (bucket_id = 'profile-photos' and name = (select auth.uid())::text || '/avatar');

-- Preserve session-revocation enforcement on projects where it is installed.
do $$
begin
  if to_regprocedure('public.is_current_session_active()') is not null then
    execute 'alter policy "Customers can delete their profile photo" on storage.objects
      using (bucket_id = ''profile-photos'' and name = (select auth.uid())::text || ''/avatar''
        and (select public.is_current_session_active()))';
  end if;
end
$$;
