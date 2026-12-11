begin;

create or replace function public.trg_block_hard_delete()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Hard delete/truncate is disabled on %. Use is_deleted to soft-delete ERP records.', tg_table_name;
  return null;
end;
$$;

drop function if exists public.hard_delete_erp_records_with_payments(uuid, jsonb);
drop function if exists public.hard_delete_erp_records(uuid, jsonb);

do $$
declare
  table_name text;
begin
  for table_name in
    select unnest(array[
      'customer', 'product', 'pricehist', 'employee', 'department',
      'job', 'jobhistory', 'sales', 'salesdetail', 'payment'
    ])
  loop
    execute format('drop trigger if exists hope_block_hard_delete on public.%I', table_name);
    execute format(
      'create trigger hope_block_hard_delete before delete on public.%I for each row execute function public.trg_block_hard_delete()',
      table_name
    );
    execute format('drop trigger if exists hope_block_hard_truncate on public.%I', table_name);
    execute format(
      'create trigger hope_block_hard_truncate before truncate on public.%I for each statement execute function public.trg_block_hard_delete()',
      table_name
    );
  end loop;
end;
$$;

notify pgrst, 'reload schema';

commit;
