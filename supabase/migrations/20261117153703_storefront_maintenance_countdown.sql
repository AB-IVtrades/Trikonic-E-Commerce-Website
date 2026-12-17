alter table public.site_settings
  add column maintenance_starts_at timestamptz;

create function private.set_storefront_maintenance_deadline()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not new.maintenance_mode then
    new.maintenance_starts_at := null;
  elsif not old.maintenance_mode then
    new.maintenance_starts_at := statement_timestamp() + interval '5 minutes';
  end if;
  return new;
end;
$$;

create trigger storefront_maintenance_deadline
before update of maintenance_mode on public.site_settings
for each row execute function private.set_storefront_maintenance_deadline();

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'site_settings'
    ) then
    alter publication supabase_realtime add table public.site_settings;
  end if;
end;
$$;
