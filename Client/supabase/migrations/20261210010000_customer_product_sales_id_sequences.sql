begin;

create sequence if not exists public.customer_custno_seq as bigint;
create sequence if not exists public.product_prodcode_seq as bigint;
create sequence if not exists public.sales_transno_seq as bigint;

do $$
declare
  column_type text;
  column_length integer;
  max_customer_suffix integer;
  max_product_suffix integer;
  max_transaction_suffix integer;
  customer_last bigint;
  product_last bigint;
  transaction_last bigint;
  customer_called boolean;
  product_called boolean;
  transaction_called boolean;
  next_customer bigint;
  next_product bigint;
  next_transaction bigint;
begin
  select data_type, character_maximum_length
  into column_type, column_length
  from information_schema.columns
  where table_schema = 'public' and table_name = 'customer' and column_name = 'custno';
  if not found or column_type not in ('character', 'character varying', 'text') then
    raise exception 'public.customer.custno must be a text-compatible column for C0001 IDs';
  end if;
  if column_length is not null and column_length < 5 then
    raise exception 'public.customer.custno must allow at least 5 characters for C0001 IDs';
  end if;

  select data_type, character_maximum_length
  into column_type, column_length
  from information_schema.columns
  where table_schema = 'public' and table_name = 'product' and column_name = 'prodcode';
  if not found or column_type not in ('character', 'character varying', 'text') then
    raise exception 'public.product.prodcode must be a text-compatible column for P0001 IDs';
  end if;
  if column_length is not null and column_length < 5 then
    raise exception 'public.product.prodcode must allow at least 5 characters for P0001 IDs';
  end if;

  select data_type, character_maximum_length
  into column_type, column_length
  from information_schema.columns
  where table_schema = 'public' and table_name = 'sales' and column_name = 'transno';
  if not found or column_type not in ('character', 'character varying', 'text') then
    raise exception 'public.sales.transno must be a text-compatible column for TR000009 IDs';
  end if;
  if column_length is not null and column_length < 8 then
    raise exception 'public.sales.transno must allow at least 8 characters for TR000009 IDs';
  end if;

  select max(substring(btrim(custno::text) from 2)::integer)
  into max_customer_suffix
  from public.customer
  where btrim(custno::text) ~ '^C[0-9]{4}$';

  select max(substring(btrim(prodcode::text) from 2)::integer)
  into max_product_suffix
  from public.product
  where btrim(prodcode::text) ~ '^P[0-9]{4}$';

  select max(substring(btrim(transno::text) from 3)::integer)
  into max_transaction_suffix
  from public.sales
  where btrim(transno::text) ~ '^TR[0-9]{6}$';

  select last_value, is_called into customer_last, customer_called
  from public.customer_custno_seq;
  select last_value, is_called into product_last, product_called
  from public.product_prodcode_seq;
  select last_value, is_called into transaction_last, transaction_called
  from public.sales_transno_seq;

  next_customer := greatest(
    coalesce(max_customer_suffix, 0) + 1,
    customer_last + case when customer_called then 1 else 0 end
  );
  next_product := greatest(
    coalesce(max_product_suffix, 0) + 1,
    product_last + case when product_called then 1 else 0 end
  );
  next_transaction := greatest(
    coalesce(max_transaction_suffix, 0) + 1,
    transaction_last + case when transaction_called then 1 else 0 end
  );

  if next_customer > 9999 then
    raise exception 'Customer number format C9999 is exhausted';
  end if;
  if next_product > 9999 then
    raise exception 'Product code format P9999 is exhausted';
  end if;
  if next_transaction > 999999 then
    raise exception 'Transaction number format TR999999 is exhausted';
  end if;

  perform setval('public.customer_custno_seq'::regclass, next_customer, false);
  perform setval('public.product_prodcode_seq'::regclass, next_product, false);
  perform setval('public.sales_transno_seq'::regclass, next_transaction, false);
end;
$$;

create or replace function public.hope_assign_customer_number()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  generated_suffix bigint;
begin
  if new.custno is null or btrim(new.custno::text) = '' then
    generated_suffix := nextval('public.customer_custno_seq'::regclass);
    if generated_suffix > 9999 then
      raise exception 'Customer number format C9999 is exhausted';
    end if;
    new.custno := 'C' || lpad(generated_suffix::text, 4, '0');
  end if;
  return new;
end;
$$;

create or replace function public.hope_assign_product_code()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  generated_suffix bigint;
begin
  if new.prodcode is null or btrim(new.prodcode::text) = '' then
    generated_suffix := nextval('public.product_prodcode_seq'::regclass);
    if generated_suffix > 9999 then
      raise exception 'Product code format P9999 is exhausted';
    end if;
    new.prodcode := 'P' || lpad(generated_suffix::text, 4, '0');
  end if;
  return new;
end;
$$;

create or replace function public.hope_assign_transaction_number()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  generated_suffix bigint;
begin
  if new.transno is null or btrim(new.transno::text) = '' then
    generated_suffix := nextval('public.sales_transno_seq'::regclass);
    if generated_suffix > 999999 then
      raise exception 'Transaction number format TR999999 is exhausted';
    end if;
    new.transno := 'TR' || lpad(generated_suffix::text, 6, '0');
  end if;
  return new;
end;
$$;

revoke all on function public.hope_assign_customer_number() from public, anon, authenticated;
revoke all on function public.hope_assign_product_code() from public, anon, authenticated;
revoke all on function public.hope_assign_transaction_number() from public, anon, authenticated;

drop trigger if exists hope_assign_customer_number on public.customer;
create trigger hope_assign_customer_number
before insert on public.customer
for each row execute function public.hope_assign_customer_number();

drop trigger if exists hope_assign_product_code on public.product;
create trigger hope_assign_product_code
before insert on public.product
for each row execute function public.hope_assign_product_code();

drop trigger if exists hope_assign_transaction_number on public.sales;
create trigger hope_assign_transaction_number
before insert on public.sales
for each row execute function public.hope_assign_transaction_number();

commit;
