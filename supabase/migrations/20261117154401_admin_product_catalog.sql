create table public.catalog_settings (
  id boolean primary key default true check (id),
  usd_to_ghs numeric check (usd_to_ghs between 0.0001 and 10000),
  use_database_catalog boolean not null default false
);
insert into public.catalog_settings default values;

create table public.catalog_products (
  id text primary key check (length(id) between 1 and 120 and id = btrim(id)),
  name text not null check (length(btrim(name)) between 1 and 200),
  category text not null check (length(btrim(category)) between 1 and 120),
  listed boolean not null default false,
  currency text not null default 'GHS' check (currency in ('GHS', 'USD')),
  price numeric not null check (price between 0.01 and 10000000),
  sale_price numeric check (sale_price between 0.01 and 10000000 and sale_price < price),
  flash_sale boolean not null default false check (not flash_sale or sale_price is not null),
  shipping_fee numeric check (shipping_fee between 0 and 10000000),
  shipping_currency text not null default 'GHS' check (shipping_currency in ('GHS', 'USD')),
  estimated_cost numeric check (estimated_cost between 0 and 10000000),
  estimated_cost_currency text not null default 'GHS' check (estimated_cost_currency in ('GHS', 'USD')),
  details jsonb not null check (jsonb_typeof(details) = 'object' and pg_column_size(details) < 100000),
  position bigint generated always as identity unique,
  updated_at timestamptz not null default clock_timestamp(),
  check (not listed or coalesce(length(btrim(details->>'image')), 0) > 0)
);

alter table public.catalog_settings enable row level security;
alter table public.catalog_products enable row level security;
revoke all on public.catalog_settings, public.catalog_products from public, anon, authenticated;
grant select on public.catalog_settings, public.catalog_products to authenticated;
grant select on public.catalog_settings, public.catalog_products to service_role;
grant update (usd_to_ghs) on public.catalog_settings to authenticated;
grant insert (id, name, category, listed, currency, price, sale_price, flash_sale,
  shipping_fee, shipping_currency, estimated_cost, estimated_cost_currency, details)
  on public.catalog_products to authenticated;
grant update (name, category, listed, currency, price, sale_price, flash_sale,
  shipping_fee, shipping_currency, estimated_cost, estimated_cost_currency, details)
  on public.catalog_products to authenticated;

create policy "Verified admins read catalog pricing settings"
  on public.catalog_settings for select to authenticated
  using ((select auth.jwt()->>'aal') = 'aal2' and (select public.is_store_admin()) and (select public.is_current_session_active()));
create policy "Verified admins change the catalog exchange rate"
  on public.catalog_settings for update to authenticated
  using ((select auth.jwt()->>'aal') = 'aal2' and (select public.is_store_admin()) and (select public.is_current_session_active()))
  with check ((select auth.jwt()->>'aal') = 'aal2' and (select public.is_store_admin()) and (select public.is_current_session_active()));
create policy "Verified admins manage products"
  on public.catalog_products for all to authenticated
  using ((select auth.jwt()->>'aal') = 'aal2' and (select public.is_store_admin()) and (select public.is_current_session_active()))
  with check ((select auth.jwt()->>'aal') = 'aal2' and (select public.is_store_admin()) and (select public.is_current_session_active()));

create function private.validate_catalog_product()
returns trigger language plpgsql set search_path = '' as $$
declare
  variant jsonb;
  rate numeric;
begin
  if new.listed and (new.currency = 'USD' or (new.shipping_currency = 'USD' and new.shipping_fee is not null)) then
    select usd_to_ghs into rate from public.catalog_settings where id for share;
    if rate is null then raise exception 'Save a USD to GHS exchange rate before publishing USD prices.'; end if;
    if new.currency = 'USD' and round(new.price * rate, 2) < 0.01 then
      raise exception 'The converted selling price must be at least GH₵0.01.';
    end if;
  end if;
  if jsonb_typeof(coalesce(new.details->'variantPrices', '[]'::jsonb)) <> 'array' then
    raise exception 'Variant prices must be a list.';
  end if;
  for variant in select value from jsonb_array_elements(coalesce(new.details->'variantPrices', '[]'::jsonb)) loop
    if jsonb_typeof(variant->'price') is distinct from 'number'
      or (variant->>'price')::numeric not between 0.01 and 10000000 then
      raise exception 'Enter a valid selling price for each variant.';
    end if;
    if new.listed and new.currency = 'USD' and round((variant->>'price')::numeric * rate, 2) < 0.01 then
      raise exception 'Each converted variant price must be at least GH₵0.01.';
    end if;
  end loop;
  new.updated_at := clock_timestamp();
  return new;
end;
$$;

create trigger validate_catalog_product
before insert or update on public.catalog_products
for each row execute function private.validate_catalog_product();

create function private.validate_catalog_rate()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.usd_to_ghs is distinct from old.usd_to_ghs and exists (
    select 1 from public.catalog_products p
    where p.listed and (
      (new.usd_to_ghs is null and (p.currency = 'USD' or (p.shipping_currency = 'USD' and p.shipping_fee is not null)))
      or (p.currency = 'USD' and (
        round(p.price * new.usd_to_ghs, 2) < 0.01 or exists (
          select 1 from jsonb_array_elements(p.details->'variantPrices') v
          where round((v->>'price')::numeric * new.usd_to_ghs, 2) < 0.01
        )
      ))
    )
  ) then
    raise exception 'This rate would make a published USD price invalid.';
  end if;
  return new;
end;
$$;

create trigger validate_catalog_rate
before update of usd_to_ghs on public.catalog_settings
for each row execute function private.validate_catalog_rate();

-- The public Edge Function and checkout use the same projection and rounding.
-- Private buying costs and the exchange rate are intentionally absent from it.
create function public.read_storefront_catalog()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select case when settings.use_database_catalog then coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', p.id, 'name', p.name, 'category', p.category,
      'description', p.details->'description',
      'image', p.details->'image', 'images', p.details->'images',
      'specs', p.details->'specs', 'availability', p.details->'availability',
      'stockQuantity', p.details->'stockQuantity',
      'colors', p.details->'colors', 'sizes', p.details->'sizes', 'types', p.details->'types',
      'tag', p.details->'tag', 'color', p.details->'color',
      'price', converted.price, 'originalPrice', converted.price,
      'shippingFee', round(p.shipping_fee * case p.shipping_currency when 'USD' then settings.usd_to_ghs else 1 end, 2),
      'salePrice', case when p.flash_sale and converted.sale > 0 and converted.sale < converted.price then converted.sale end,
      'flashSale', coalesce(p.flash_sale and converted.sale > 0 and converted.sale < converted.price, false),
      'variantPrices', coalesce((
        select jsonb_agg((v.value - 'price') || jsonb_build_object(
          'price', round((v.value->>'price')::numeric * converted.multiplier, 2)
        ) order by v.ordinality)
        from jsonb_array_elements(p.details->'variantPrices') with ordinality v
      ), '[]'::jsonb)
    ) order by p.position)
    from public.catalog_products p
    cross join lateral (
      select case p.currency when 'USD' then settings.usd_to_ghs else 1 end as multiplier
    ) fx
    cross join lateral (
      select fx.multiplier, round(p.price * fx.multiplier, 2) as price,
        round(p.sale_price * fx.multiplier, 2) as sale
    ) converted
    where p.listed
  ), '[]'::jsonb) else null end
  from public.catalog_settings settings where settings.id;
$$;
revoke all on function public.read_storefront_catalog() from public, anon, authenticated;
grant execute on function public.read_storefront_catalog() to service_role;
