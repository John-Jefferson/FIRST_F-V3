begin;

create sequence if not exists public.employee_empno_seq as bigint;

do $$
declare
  max_empno numeric;
  next_empno bigint;
begin
  select max(
    case
      when btrim(empno::text) ~ '^[0-9]+$' then btrim(empno::text)::numeric
      else null
    end
  )
  into max_empno
  from public.employee;

  if max_empno >= 9223372036854775807 then
    raise exception 'Employee number sequence cannot exceed the bigint range';
  end if;

  next_empno := greatest(coalesce(max_empno, 0) + 1, 1)::bigint;
  perform setval('public.employee_empno_seq'::regclass, next_empno, false);
end;
$$;

create or replace function public.hope_assign_employee_number()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.empno is null or btrim(new.empno::text) = '' then
    new.empno := nextval('public.employee_empno_seq'::regclass);
  end if;
  return new;
end;
$$;

revoke all on function public.hope_assign_employee_number() from public, anon, authenticated;

drop trigger if exists hope_assign_employee_number on public.employee;
create trigger hope_assign_employee_number
before insert on public.employee
for each row execute function public.hope_assign_employee_number();

commit;
