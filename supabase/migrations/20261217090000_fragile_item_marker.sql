alter table public.catalog_products
  add column if not exists fragile boolean not null default false;
grant insert (id, name, category, listed, currency, price, sale_price, flash_sale,
  shipping_fee, shipping_currency, estimated_cost, estimated_cost_currency, details, fragile)
  on public.catalog_products to authenticated;
grant update (name, category, listed, currency, price, sale_price, flash_sale,
  shipping_fee, shipping_currency, estimated_cost, estimated_cost_currency, details, fragile)
  on public.catalog_products to authenticated;

create or replace function public.read_storefront_catalog()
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
      'fragile', p.fragile,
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
