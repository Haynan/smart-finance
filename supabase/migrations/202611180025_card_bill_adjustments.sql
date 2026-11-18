create table private.card_bill_adjustments (
  id uuid primary key default gen_random_uuid(),household_id uuid not null references public.households(id),
  bill_id uuid not null,item_id uuid,kind text not null check(kind in('REFUND','FEE','CARRY')),posting_date date not null,
  cents bigint not null check(cents between -999999999999999 and 999999999999999 and cents<>0),
  source_bill_id uuid,source_item_id uuid,origin_item_id uuid,source_transaction_id uuid,obligation_id uuid,
  snapshot jsonb not null check(jsonb_typeof(snapshot)='object'),created_by uuid not null,created_at timestamptz not null default clock_timestamp(),
  unique(household_id,id),unique(item_id),unique(source_transaction_id),unique(source_item_id),
  check(
    (kind='REFUND' and cents<0 and source_transaction_id is not null and num_nonnulls(source_bill_id,source_item_id,origin_item_id,obligation_id)=0)
    or (kind='FEE' and cents>0 and item_id is not null and obligation_id is not null and num_nonnulls(source_bill_id,source_item_id,origin_item_id,source_transaction_id)=0)
    or (kind='CARRY' and cents>0 and num_nulls(item_id,source_bill_id,source_item_id,origin_item_id,obligation_id)=0 and source_bill_id<>bill_id and source_transaction_id is null)),
  foreign key(household_id,bill_id) references private.card_bills(household_id,id),
  foreign key(household_id,source_bill_id) references private.card_bills(household_id,id),
  foreign key(household_id,item_id) references private.card_bill_items(household_id,id),
  foreign key(household_id,source_item_id) references private.card_bill_items(household_id,id),
  foreign key(household_id,origin_item_id) references private.card_bill_items(household_id,id),
  foreign key(household_id,source_transaction_id) references private.bank_transactions(household_id,id),
  foreign key(household_id,obligation_id) references private.obligations(household_id,id),
  foreign key(household_id,created_by) references public.household_members(household_id,id)
);
create index card_bill_adjustments_bill on private.card_bill_adjustments(household_id,bill_id,created_at,id);
create index card_bill_carry_obligation on private.card_bill_adjustments(household_id,obligation_id) where kind='CARRY';
create table private.card_bill_refund_parts (
  household_id uuid not null,adjustment_id uuid not null,original_item_id uuid not null,obligation_id uuid not null,
  cents bigint not null check(cents between 1 and 999999999999999),
  share_a bigint not null check(share_a between -999999999999999 and 0),share_b bigint not null check(share_b between -999999999999999 and 0),
  components jsonb not null check(jsonb_typeof(components)='array'),
  check(share_a+share_b=-cents),primary key(adjustment_id,obligation_id),
  foreign key(household_id,adjustment_id) references private.card_bill_adjustments(household_id,id),
  foreign key(household_id,original_item_id) references private.card_bill_items(household_id,id),
  foreign key(household_id,obligation_id) references private.obligations(household_id,id)
);
create index card_bill_refund_parts_obligation on private.card_bill_refund_parts(household_id,obligation_id);
create index card_bill_refund_parts_item on private.card_bill_refund_parts(original_item_id);
alter table private.card_bill_adjustments enable row level security;
alter table private.card_bill_refund_parts enable row level security;
create policy card_bill_adjustments_read on private.card_bill_adjustments for select to authenticated using(private.financial_member(household_id));
create policy card_bill_refund_parts_read on private.card_bill_refund_parts for select to authenticated using(private.financial_member(household_id));
revoke all on private.card_bill_adjustments,private.card_bill_refund_parts from public,anon,authenticated,service_role;
grant select on private.card_bill_adjustments,private.card_bill_refund_parts to authenticated;
create trigger immutable_card_bill_adjustment before update or delete on private.card_bill_adjustments for each row execute function private.immutable_audit();
create trigger immutable_card_bill_refund_part before update or delete on private.card_bill_refund_parts for each row execute function private.immutable_audit();

create function private.card_refund_group(p_delta bigint,p_capacity bigint[],p_used bigint[]) returns bigint[]
language sql immutable strict security invoker set search_path='' as $$
  with spent as (select sum(u)::bigint as amount from unnest(p_used) u),
  deltas as (
    select array_agg(greatest(0,target-used) order by i) as portions,sum(greatest(0,target-used)) as wanted
    from spent cross join lateral unnest(case when p_delta>0 then private.card_bill_hamilton(spent.amount+p_delta,p_capacity) end,p_used)
      with ordinality q(target,used,i)
  )
  select case when p_delta=0 then array_fill(0::bigint,array[cardinality(p_capacity)])
    when wanted=p_delta then portions else private.card_bill_hamilton(p_delta,portions) end
  from deltas;
$$;

create function private.card_refund_shares(p_amount bigint,p_components jsonb) returns jsonb
language plpgsql immutable security invoker set search_path='' as $$
declare c jsonb;n int;i int;m int;sign bigint;
  original_a bigint[]:='{}';original_b bigint[]:='{}';prior_a bigint[]:='{}';prior_b bigint[]:='{}';
  used bigint[];original bigint[];positives bigint[];positive_used bigint[];discounts bigint[];discount_used bigint[];
  net bigint[]:=array[0::bigint,0::bigint];returned bigint[]:=array[0::bigint,0::bigint];
  total bigint;previous bigint;cumulative bigint;net_before bigint[];net_after bigint[];
  discount_capacity bigint;discount_before bigint;discount_delta bigint;positive_delta bigint;ds bigint[];ps bigint[];
  delta_a bigint[];delta_b bigint[];result jsonb:='[]';
begin
  if p_amount is null or p_amount not between 1 and 999999999999999 or jsonb_typeof(p_components) is distinct from 'array' then
    raise exception 'Informe os componentes congelados do estorno.' using errcode='22023';end if;
  n:=jsonb_array_length(p_components);
  if n not between 1 and 100 then raise exception 'Quantidade de componentes inválida.' using errcode='22023';end if;
  for c in select value from jsonb_array_elements(p_components) loop
    if jsonb_typeof(c->'original') is distinct from 'array' or jsonb_typeof(c->'reversed') is distinct from 'array'
      or jsonb_array_length(c->'original')<>2 or jsonb_array_length(c->'reversed')<>2
      or exists(select from jsonb_array_elements((c->'original')||(c->'reversed')) v where jsonb_typeof(v)<>'string' or v#>>'{}' !~ '^(0|-?[1-9][0-9]{0,14})$') then
      raise exception 'Shares de estorno inválidos.' using errcode='22023';end if;
    original:=array[(c#>>'{original,0}')::bigint,(c#>>'{original,1}')::bigint];
    used:=array[(c#>>'{reversed,0}')::bigint,(c#>>'{reversed,1}')::bigint];
    total:=original[1]+original[2];sign:=case when total<0 then -1 else 1 end;
    if total=0 or abs(total)>999999999999999 or exists(select from unnest(original,used) q(o,u) where o*sign<0 or -u*sign not between 0 and o*sign)
      then raise exception 'Sinal ou limite de share original inválido.' using errcode='22023';end if;
    net:=array[net[1]+original[1],net[2]+original[2]];
    returned:=array[returned[1]-used[1],returned[2]-used[2]];
    original_a:=array_append(original_a,original[1]);original_b:=array_append(original_b,original[2]);
    prior_a:=array_append(prior_a,used[1]);prior_b:=array_append(prior_b,used[2]);
  end loop;
  total:=net[1]+net[2];previous:=returned[1]+returned[2];cumulative:=previous+p_amount;
  if net[1]<0 or net[2]<0 or total>999999999999999 or previous<0 or cumulative>total then
    raise exception 'O estorno excede o valor líquido aprovado ou o saldo disponível.' using errcode='22023';end if;
  net_before:=private.allocate_pair(previous,net[1],net[2]);net_after:=private.allocate_pair(cumulative,net[1],net[2]);
  for m in 1..2 loop
    original:=case when m=1 then original_a else original_b end;
    used:=case when m=1 then prior_a else prior_b end;
    select array_agg(greatest(0,q.o) order by q.i),array_agg(greatest(0,-q.u) order by q.i),
      array_agg(greatest(0,-q.o) order by q.i),array_agg(greatest(0,q.u) order by q.i),sum(greatest(0,-q.o)),sum(greatest(0,q.u))
      into positives,positive_used,discounts,discount_used,discount_capacity,discount_before
      from unnest(original,used) with ordinality q(o,u,i);
    if returned[m]<>net_before[m] or discount_before<>div(previous::numeric*discount_capacity,total) then
      raise exception 'As devoluções anteriores divergem da base aprovada.' using errcode='22023';end if;
    discount_delta:=div(cumulative::numeric*discount_capacity,total)::bigint-discount_before;
    positive_delta:=net_after[m]-net_before[m]+discount_delta;
    ds:=private.card_refund_group(discount_delta,discounts,discount_used);
    ps:=private.card_refund_group(positive_delta,positives,positive_used);
    select array_agg(g.d-g.p order by g.i) into used from unnest(ds,ps) with ordinality g(d,p,i);
    if m=1 then delta_a:=used;else delta_b:=used;end if;
  end loop;
  for i in 1..n loop
    result:=result||jsonb_build_array(((p_components->(i-1))-array['original','reversed'])||jsonb_build_object(
      'cents',(delta_a[i]+delta_b[i])::text,'shares',jsonb_build_array(delta_a[i]::text,delta_b[i]::text)));
  end loop;
  return jsonb_build_object('shares',jsonb_build_array((net_before[1]-net_after[1])::text,(net_before[2]-net_after[2])::text),'components',result);
end;
$$;

create function private.card_bill_adjustment_balance(p_household uuid,p_obligation uuid,p_exclude uuid default null)
returns table(due_a bigint,due_b bigint,paid_a bigint,paid_b bigint,reserved bigint) language sql stable security invoker rows 1 set search_path='' as $$
  select (o.snapshot#>>'{shares,0}')::bigint+r.a,(o.snapshot#>>'{shares,1}')::bigint+r.b,p.a,p.b,p.reserved
  from private.active_obligations o
  cross join lateral(select coalesce(sum(r.share_a),0)::bigint a,coalesce(sum(r.share_b),0)::bigint b
    from private.card_bill_refund_parts r where r.household_id=o.household_id and r.obligation_id=o.id) r
  cross join lateral(select coalesce(sum(a.financed_a_cents) filter(where pay.status='CONFIRMED'),0)::bigint a,
    coalesce(sum(a.financed_b_cents) filter(where pay.status='CONFIRMED'),0)::bigint b,
    coalesce(sum(a.cents) filter(where pay.status='PROVISIONAL'),0)::bigint reserved
    from private.payment_allocations a join private.payments pay on pay.household_id=a.household_id and pay.id=a.payment_id and pay.version=a.payment_version
    where a.household_id=o.household_id and a.obligation_id=o.id and pay.id is distinct from p_exclude and pay.status<>'REVERSED') p
  where o.household_id=p_household and o.id=p_obligation;
$$;

create function private.card_bill_adjustment_source(p_household uuid,p_transaction uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.card_bill_transaction_basis(p_household,t.id)||jsonb_build_object('status',t.status,'currency',t.currency,'source',t.source,
    'transferId',private.active_transfer_id(p_household,t.id),'originPending',private.classification_origin_pending(t))
  from private.bank_transactions t where t.household_id=p_household and t.id=p_transaction;
$$;

create function private.card_bill_adjustment_original(p_household uuid,p_item uuid) returns uuid
language sql stable security invoker set search_path='' as $$
  select o.id from private.card_bill_items i
  left join private.bank_transactions t on t.household_id=i.household_id and t.id=i.transaction_id
  left join private.card_bill_adjustments fee on fee.household_id=i.household_id and fee.item_id=i.id and fee.kind='FEE'
  left join lateral(select min(l.obligation_id::text)::uuid id,count(*) n,sum(l.cents) cents from private.active_transaction_obligation_links l
    where l.household_id=i.household_id and l.transaction_id=i.transaction_id) linked on true
  join private.active_obligations o on o.household_id=i.household_id and o.id=coalesce(fee.obligation_id,linked.id)
  where i.household_id=p_household and i.id=p_item and i.removed_at is null and o.total_cents=i.cents
    and (fee.id is not null or (linked.n=1 and linked.cents=i.cents and t.cents=i.cents and t.direction='OUT'
      and t.economic_type in('EXPENSE','FEE') and t.review_state='CONFIRMED' and t.import_undone_at is null
      and private.effective_transaction_id(t.household_id,t.id)=t.id and not private.classification_origin_pending(t)));
$$;

create function private.plan_card_bill_refund(p_household uuid,b private.card_bills,x jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare source jsonb;old_item private.card_bill_items;original_bill private.card_bills;o private.obligations;
  entry jsonb;amount bigint;slice bigint;allocated bigint:=0;unpaid bigint:=0;pending bigint:=0;rows jsonb:='[]';components jsonb;correction jsonb;
  balance record;before_open bigint;after_open bigint;after_a bigint;after_b bigint;part_credit bigint;
  scope_id uuid;plan_id uuid;seen uuid[]:='{}';
begin
  if x-array['kind','billId','billVersion','postingDate','transactionId','transactionVersion','itemId','originals']<>'{}'::jsonb
    or not(x ?& array['transactionId','transactionVersion','itemId','originals'])
    or jsonb_typeof(x->'transactionId') is distinct from 'string' or jsonb_typeof(x->'itemId') not in('null','string')
    or jsonb_typeof(x->'transactionVersion') is distinct from 'number' or x->>'transactionVersion' !~ '^[1-9][0-9]*$'
    or jsonb_typeof(x->'originals') is distinct from 'array' or jsonb_array_length(x->'originals') not between 1 and 100 then
    raise exception 'Selecione o crédito e os originais devolvidos.' using errcode='22023';end if;
  source:=private.card_bill_adjustment_source(p_household,(x->>'transactionId')::uuid);
  if source is null or source->>'accountId' is distinct from b.account_id::text then raise exception 'Crédito indisponível.' using errcode='42501';end if;
  if source->'version' is distinct from x->'transactionVersion' then raise exception 'Origem alterada.' using errcode='40001';end if;
  if source->>'direction' is distinct from 'IN' or source->>'canonicalId' is distinct from x->>'transactionId'
    or source->>'importUndoneAt' is not null or source->>'transferId' is not null or source->>'originPending'='true'
    or source->>'economicType' not in('UNCLASSIFIED','REFUND') or source->>'currency' is distinct from 'BRL'
    or coalesce(source->>'cents','') !~ '^[1-9][0-9]{0,14}$'
    or (source->>'status' is distinct from 'POSTED' and not(source->>'source'='MANUAL' and source->>'reviewState'='CONFIRMED'))
    or exists(select from private.card_bill_adjustments a where a.household_id=p_household and a.source_transaction_id=(x->>'transactionId')::uuid)
    then raise exception 'Crédito incompatível ou já aplicado; confira a origem.' using errcode='22023';end if;
  amount:=(source->>'cents')::bigint;
  if (x->>'postingDate')::date<(source->>'date')::date then raise exception 'Competência anterior ao crédito.' using errcode='22023';end if;
  for entry in select value from jsonb_array_elements(x->'originals') loop
    if jsonb_typeof(entry) is distinct from 'object' or entry-array['itemId','cents']<>'{}'::jsonb
      or jsonb_typeof(entry->'itemId') is distinct from 'string' or jsonb_typeof(entry->'cents') is distinct from 'string'
      or entry->>'cents' !~ '^[1-9][0-9]{0,14}$' then raise exception 'Original ou valor inválido.' using errcode='22023';end if;
    select * into old_item from private.card_bill_items i where i.household_id=p_household and i.id=(entry->>'itemId')::uuid and i.removed_at is null;
    if not found then raise exception 'Original indisponível.' using errcode='42501';end if;
    select * into original_bill from private.card_bills cb where cb.household_id=p_household and cb.id=old_item.bill_id;
    if original_bill.account_id<>b.account_id then raise exception 'O original pertence a outro cartão.' using errcode='42501';end if;
    select * into o from private.active_obligations where household_id=p_household and id=private.card_bill_adjustment_original(p_household,old_item.id);
    if not found or o.id=any(seen) or o.period>date_trunc('month',(source->>'date')::date)::date then
      raise exception 'Original não aprovado, repetido ou posterior ao crédito.' using errcode='22023';end if;
    select c.commitment_id into plan_id from private.card_purchase_occurrences c
      where c.household_id=p_household and c.effective_obligation_id=o.id;
    if cardinality(seen)>0 and (scope_id is null or plan_id is distinct from scope_id) then
      raise exception 'Confirme ocorrências do mesmo plano em conjunto.' using errcode='22023';end if;
    scope_id:=plan_id;seen:=array_append(seen,o.id);slice:=(entry->>'cents')::bigint;allocated:=allocated+slice;
    select jsonb_agg(jsonb_build_object('componentId',c.id,'kind',c.kind,'original',c.snapshot->'shares',
      'reversed',jsonb_build_array(a.a::text,a.b::text)) order by c.position) into components
    from private.obligation_components c cross join lateral (
      select coalesce(sum((p#>>'{shares,0}')::bigint),0) a,coalesce(sum((p#>>'{shares,1}')::bigint),0) b
      from private.card_bill_refund_parts r cross join lateral jsonb_array_elements(r.components) p
      where r.household_id=p_household and r.obligation_id=o.id and p->>'componentId'=c.id::text
    ) a where c.household_id=p_household and c.obligation_id=o.id;
    correction:=private.card_refund_shares(slice,components);
    select * into strict balance from private.card_bill_adjustment_balance(p_household,o.id);
    after_a:=balance.due_a+(correction#>>'{shares,0}')::bigint;
    after_b:=balance.due_b+(correction#>>'{shares,1}')::bigint;
    before_open:=greatest(0,balance.due_a-balance.paid_a)+greatest(0,balance.due_b-balance.paid_b);
    after_open:=greatest(0,after_a-balance.paid_a)+greatest(0,after_b-balance.paid_b);
    part_credit:=slice-(before_open-after_open);pending:=pending+part_credit;unpaid:=unpaid+before_open-after_open;
    rows:=rows||jsonb_build_array(correction||jsonb_build_object('itemId',old_item.id,'obligationId',o.id,'obligationVersion',o.version,
      'amountCents',slice::text,'dueBefore',jsonb_build_array(greatest(0,balance.due_a-balance.paid_a)::text,greatest(0,balance.due_b-balance.paid_b)::text),
      'dueAfter',jsonb_build_array(greatest(0,after_a-balance.paid_a)::text,greatest(0,after_b-balance.paid_b)::text),
      'approvedDueBefore',jsonb_build_array(balance.due_a::text,balance.due_b::text),'approvedDueAfter',jsonb_build_array(after_a::text,after_b::text),
      'creditReviewCents',part_credit::text,'funded',jsonb_build_array(balance.paid_a::text,balance.paid_b::text),'reservedCents',balance.reserved::text));
  end loop;
  if allocated<>amount then raise exception 'Os originais precisam somar o crédito integral.' using errcode='22023';end if;
  return jsonb_build_object('amountCents',amount::text,'basis',source,'effect',jsonb_build_object('kind','REFUND','originals',rows,
    'unpaidReductionCents',unpaid::text,'creditReviewCents',pending::text));
end;
$$;

create function private.plan_card_bill_fee(p_household uuid,b private.card_bills,x jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare i private.card_bill_items;t private.bank_transactions;o private.obligations;
  approved jsonb;due date;cat uuid;posting date:=(x->>'postingDate')::date;
begin
  if x-array['kind','billId','billVersion','postingDate','itemId','categoryId','responsibility']<>'{}'::jsonb
    or not(x ?& array['itemId','categoryId','responsibility'])
    or jsonb_typeof(x->'itemId') is distinct from 'string' or jsonb_typeof(x->'categoryId') not in('string','null')
    or jsonb_typeof(x->'responsibility') is distinct from 'object' then
    raise exception 'Informe a origem e a responsabilidade do encargo.' using errcode='22023';end if;
  cat:=(x->>'categoryId')::uuid;
  if cat is not null and not exists(select from private.categories c where c.household_id=p_household and c.id=cat and not c.archived) then
    raise exception 'Categoria indisponível.' using errcode='42501';end if;
  select * into i from private.card_bill_items where household_id=p_household and bill_id=b.id and id=(x->>'itemId')::uuid and removed_at is null;
  if not found then raise exception 'Encargo indisponível.' using errcode='42501';end if;
  if i.cents is null or i.cents<=0 or exists(select from private.card_bill_adjustments a where a.household_id=p_household and a.item_id=i.id)
    or (i.imported_charge_id is not null and private.card_bill_charge_basis(p_household,b.imported_bill_id,i.imported_charge_id) is distinct from i.approved_basis) then
    raise exception 'Origem de encargo divergente, duplicada ou sem BRL.' using errcode='22023';end if;
  due:=greatest(posting,b.due_date);
  approved:=private.approve_purchase(p_household,jsonb_build_object('description',left('Encargo: '||i.description,200),
    'period',date_trunc('month',posting)::date,'dueDate',due,'total',i.cents::text,
    'components',jsonb_build_array(jsonb_build_object('description',left(i.description,200),'kind','FEE','cents',i.cents::text,'policy',x->'responsibility'))));
  if i.transaction_id is not null then
    select * into t from private.bank_transactions where household_id=p_household and id=i.transaction_id;
    select * into o from private.active_obligations where household_id=p_household and id=private.card_bill_adjustment_original(p_household,i.id);
    if not found or t.economic_type<>'FEE' or o.snapshot->'shares' is distinct from approved->'shares'
      or t.category_id is distinct from cat then raise exception 'Confirme a mesma composição já aprovada para o encargo.' using errcode='22023';end if;
    approved:=o.snapshot;
  end if;
  return jsonb_build_object('amountCents',i.cents::text,'basis',jsonb_build_object('item',i.approved_basis,'purchase',approved,
    'obligationVersion',o.version,'transactionVersion',t.version),
    'effect',jsonb_build_object('kind','FEE','itemId',i.id,'obligationId',o.id,'shares',approved->'shares','reused',o.id is not null));
end;
$$;

create function private.card_bill_carry_origin_conflicts(p_household uuid,p_obligation uuid,p_origin uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(select from private.card_bill_adjustments a where a.household_id=p_household and a.kind='CARRY'
    and a.obligation_id=p_obligation and a.origin_item_id<>p_origin);
$$;

create function private.plan_card_bill_carry(p_household uuid,b private.card_bills,x jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare s private.card_bills;i private.card_bill_items;o private.obligations;origin uuid;
  amt bigint;available bigint;reserved bigint;same_bill_refunds bigint;balance record;
begin
  if x-array['kind','billId','billVersion','postingDate','priorBillId','sourceItemId','itemId','cents']<>'{}'::jsonb
    or not(x ?& array['priorBillId','sourceItemId','itemId','cents'])
    or jsonb_typeof(x->'priorBillId') is distinct from 'string' or jsonb_typeof(x->'sourceItemId') is distinct from 'string'
    or jsonb_typeof(x->'itemId') not in('string','null') or jsonb_typeof(x->'cents') is distinct from 'string' or x->>'cents' !~ '^[1-9][0-9]{0,14}$' then
    raise exception 'Informe a fatura anterior e o saldo documentado.' using errcode='22023';end if;
  select * into s from private.card_bills where household_id=p_household and id=(x->>'priorBillId')::uuid and account_id=b.account_id;
  if not found then raise exception 'Fatura anterior indisponível.' using errcode='42501';end if;
  if coalesce(s.closing_date,s.due_date) is null or coalesce(b.closing_date,b.due_date) is null
    or coalesce(s.closing_date,s.due_date)>=coalesce(b.closing_date,b.due_date) then
    raise exception 'Confirme a sequência das faturas do mesmo cartão.' using errcode='22023';end if;
  select * into i from private.card_bill_items where household_id=p_household and bill_id=s.id and id=(x->>'sourceItemId')::uuid and removed_at is null;
  if not found then raise exception 'Item da fatura anterior indisponível.' using errcode='42501';end if;
  if exists(select from private.card_bill_adjustments a where a.household_id=p_household and a.source_item_id=i.id) then
    raise exception 'Esse saldo já está representado em outra fatura.' using errcode='40001';end if;
  select origin_item_id into origin from private.card_bill_adjustments a where a.household_id=p_household and a.item_id=i.id and a.kind='CARRY';
  origin:=coalesce(origin,i.id);
  select * into o from private.active_obligations where household_id=p_household and id=private.card_bill_adjustment_original(p_household,origin);
  if not found then raise exception 'A origem do saldo exige conferência.' using errcode='22023';end if;
  if private.card_bill_carry_origin_conflicts(p_household,o.id,origin) then
    raise exception 'A obrigação já tem saldo carregado por outra origem.' using errcode='40001';end if;
  select * into strict balance from private.card_bill_adjustment_balance(p_household,o.id);
  reserved:=balance.reserved;
  available:=greatest(0,greatest(0,balance.due_a-balance.paid_a)+greatest(0,balance.due_b-balance.paid_b)-reserved);
  select coalesce(sum((entry->>'amountCents')::bigint-(entry->>'creditReviewCents')::bigint),0)::bigint into same_bill_refunds
  from private.card_bill_adjustments a cross join lateral jsonb_array_elements(a.snapshot#>'{effect,originals}') entry
  where a.household_id=p_household and a.bill_id=b.id and a.kind='REFUND' and entry->>'obligationId'=o.id::text;
  amt:=(x->>'cents')::bigint;
  if amt<>available and amt<>available+same_bill_refunds then raise exception 'Saldo documentado diverge do valor de origem.' using errcode='22023';end if;
  return jsonb_build_object('amountCents',amt::text,'basis',jsonb_build_object('previousBillVersion',s.version,'sourceItemBasis',i.approved_basis,
    'obligationVersion',o.version,'due',jsonb_build_array(balance.due_a::text,balance.due_b::text),
    'paid',jsonb_build_array(balance.paid_a::text,balance.paid_b::text),'reservedCents',reserved::text,'sameBillRefundCents',same_bill_refunds::text),
    'effect',jsonb_build_object('kind','CARRY','priorBillId',s.id,'sourceItemId',i.id,'originItemId',origin,'obligationId',o.id,
      'carriedCents',amt::text,'eligibleCents',available::text));
end;
$$;

create function private.plan_card_bill_adjustment(p_household uuid,x jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare b private.card_bills;i private.card_bill_items;date_posted date;compose boolean;
  k text:=x->>'kind';q jsonb;expected bigint;
begin
  if jsonb_typeof(x) is distinct from 'object' or coalesce(k,'') not in('REFUND','FEE','CARRY')
    or jsonb_typeof(x->'billId') is distinct from 'string'
    or jsonb_typeof(x->'billVersion') is distinct from 'number' or x->>'billVersion' !~ '^[1-9][0-9]*$'
    or coalesce(x->>'postingDate','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception 'Revise os dados do ajuste.' using errcode='22023';end if;
  select * into b from private.card_bills where id=(x->>'billId')::uuid and household_id=p_household;
  if not found then raise exception 'Fatura indisponível.' using errcode='42501';end if;
  if b.version<>(x->>'billVersion')::integer then raise exception 'Fatura alterada.' using errcode='40001';end if;
  date_posted:=(x->>'postingDate')::date;
  if date_posted not between date '0001-01-01' and date '9999-12-31' then raise exception 'Data inválida.' using errcode='22023';end if;
  if exists(select from public.period_closures c where c.household_id=p_household and c.period=date_trunc('month',date_posted)::date and c.reopened_at is null)
    then raise exception 'Competência de ajuste fechada.' using errcode='P0002';end if;
  compose:=not exists(select from public.period_closures c where c.household_id=p_household and c.reopened_at is null
    and c.period in(date_trunc('month',b.closing_date)::date,date_trunc('month',b.due_date)::date));
  if not compose and k<>'REFUND' then raise exception 'Competência da fatura fechada.' using errcode='P0002';end if;
  if compose and b.imported_bill_id is not null and not exists(select from private.imported_bills s where s.household_id=p_household
    and s.id=b.imported_bill_id and private.card_bill_source(s.data)=b.source_snapshot) then raise exception 'Fonte da fatura divergente.' using errcode='40001';end if;
  case k
    when 'REFUND' then q:=private.plan_card_bill_refund(p_household,b,x);
    when 'FEE' then q:=private.plan_card_bill_fee(p_household,b,x);
    when 'CARRY' then q:=private.plan_card_bill_carry(p_household,b,x);
  end case;
  if k<>'FEE' and x->>'itemId' is not null then
    select * into i from private.card_bill_items where id=(x->>'itemId')::uuid and household_id=p_household and bill_id=b.id and removed_at is null;
    expected:=(q->>'amountCents')::bigint*case when k='REFUND' then -1 else 1 end;
    if not found or i.kind<>'ADJUSTMENT' or i.imported_charge_id is not null or i.cents is distinct from expected
      or exists(select from private.card_bill_adjustments a where a.item_id=i.id) then
      raise exception 'A linha conferida não corresponde ao ajuste.' using errcode='22023';end if;
  end if;
  return x||q||jsonb_build_object('compose',compose);
end;
$$;

create function private.persist_card_bill_fee(p_household uuid,q jsonb) returns uuid
language plpgsql security invoker set search_path='' as $$
declare source uuid:=(q#>>'{effect,obligationId}')::uuid;approved jsonb:=q#>'{basis,purchase}';
  commitment_id uuid:=gen_random_uuid();comp_id uuid:=gen_random_uuid();e jsonb:=approved#>'{components,0}';member integer;
begin
  if source is not null then return source;end if;
  source:=gen_random_uuid();
  insert into private.commitments(id,household_id,description) values(commitment_id,p_household,approved->>'description');
  insert into private.obligations(id,household_id,commitment_id,sequence,period,due_date,total_cents,snapshot)
    values(source,p_household,commitment_id,1,(approved->>'period')::date,(approved->>'dueDate')::date,(approved->>'total')::bigint,approved);
  insert into private.obligation_components(id,household_id,obligation_id,position,description,kind,cents,snapshot,category_id)
    values(comp_id,p_household,source,1,e->>'description','FEE',(e->>'signedCents')::bigint,e,(q->>'categoryId')::uuid);
  for member in 0..1 loop
    insert into private.component_shares(household_id,component_id,member_id,weight,cents,snapshot) values(p_household,comp_id,
      (approved->'members'->>member)::uuid,(e#>'{snapshot,weights}'->>member)::bigint,(e->'shares'->>member)::bigint,e->'snapshot');
  end loop;
  return source;
end;
$$;

create function public.preview_card_bill_adjustment(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;q jsonb;
begin
  actor:=private.duplicate_actor();q:=private.plan_card_bill_adjustment(actor.household_id,p_payload);
  return jsonb_build_object('ok',true,'data',q,'version',(q->>'billVersion')::integer,'correlationId',gen_random_uuid());
exception when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Origem indisponível para esta sessão.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT',sqlerrm);
  when no_data_found then return private.sync_error('PERIOD_CLOSED','Escolha uma competência aberta para o ajuste.');
  when data_exception or check_violation or not_null_violation then return private.sync_error('VALIDATION_ERROR',sqlerrm);
end;
$$;

create function public.record_card_bill_adjustment(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;saved private.operation_keys;fingerprint text;q jsonb;result jsonb;
  correlation uuid:=gen_random_uuid();adjustment_id uuid:=gen_random_uuid();item uuid;obligation uuid;bill uuid;
  kind_value text;cents_value bigint;row_value jsonb;compose boolean;new_version integer;
begin
  actor:=private.duplicate_actor();
  if p_key is null or p_version is null or p_version<=0 or p_reason is null or length(btrim(p_reason)) not between 3 and 500 then
    raise exception 'Informe a confirmação e o motivo.' using errcode='22023';end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada.' using errcode='42501';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys k where k.household_id=actor.household_id and k.actor_id=actor.id
    and k.operation='record_card_bill_adjustment' and k.key=p_key;
  if found then if saved.payload_hash=fingerprint then return saved.result;end if;raise exception 'Chave reutilizada.' using errcode='P0004';end if;
  q:=private.plan_card_bill_adjustment(actor.household_id,p_payload);
  if q is distinct from p_preview or p_version<>(q->>'billVersion')::integer then raise exception 'Prévia alterada.' using errcode='40001';end if;
  kind_value:=q->>'kind';bill:=(q->>'billId')::uuid;item:=(q->>'itemId')::uuid;compose:=(q->>'compose')::boolean;
  cents_value:=(q->>'amountCents')::bigint*case when kind_value='REFUND' then -1 else 1 end;
  if compose and item is null then
    insert into private.card_bill_items(household_id,bill_id,kind,description,cents,original_cents,original_currency,approved_basis,created_by)
    values(actor.household_id,bill,'ADJUSTMENT',case when kind_value='REFUND' then 'Estorno vinculado' else 'Saldo anterior carregado' end,
      cents_value,cents_value,'BRL',jsonb_build_object('cents',cents_value::text,'currency','BRL'),actor.id) returning id into item;
  end if;
  if kind_value='FEE' then obligation:=private.persist_card_bill_fee(actor.household_id,q);
  elsif kind_value='CARRY' then obligation:=(q#>>'{effect,obligationId}')::uuid;end if;
  insert into private.card_bill_adjustments(id,household_id,bill_id,item_id,kind,posting_date,cents,source_bill_id,source_item_id,origin_item_id,
    source_transaction_id,obligation_id,snapshot,created_by)
  values(adjustment_id,actor.household_id,bill,item,kind_value,(q->>'postingDate')::date,cents_value,
    (q#>>'{effect,priorBillId}')::uuid,(q#>>'{effect,sourceItemId}')::uuid,(q#>>'{effect,originItemId}')::uuid,
    (q->>'transactionId')::uuid,obligation,q,actor.id);
  if kind_value='REFUND' then
    for row_value in select value from jsonb_array_elements(q#>'{effect,originals}') loop
      insert into private.card_bill_refund_parts(household_id,adjustment_id,original_item_id,obligation_id,cents,share_a,share_b,components)
      values(actor.household_id,adjustment_id,(row_value->>'itemId')::uuid,(row_value->>'obligationId')::uuid,(row_value->>'amountCents')::bigint,
        (row_value#>>'{shares,0}')::bigint,(row_value#>>'{shares,1}')::bigint,row_value->'components');
    end loop;
  end if;
  new_version:=p_version;
  if compose then
    update private.card_bills set version=version+1,updated_at=clock_timestamp() where household_id=actor.household_id and id=bill returning version into new_version;
  end if;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
  values(actor.household_id,actor.id,'card_bill_adjustment.'||lower(kind_value),adjustment_id,
    jsonb_build_object('billId',bill,'itemId',item,'effect',q->'effect'),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',adjustment_id),'version',new_version,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
  values(actor.household_id,actor.id,'record_card_bill_adjustment',p_key,fingerprint,result);
  return result;
exception when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Origem indisponível para esta sessão.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT',sqlerrm);
  when no_data_found then return private.sync_error('PERIOD_CLOSED','Escolha uma competência aberta para o ajuste.');
  when assert_failure then return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já representa outra confirmação.');
  when data_exception or check_violation or not_null_violation then return private.sync_error('VALIDATION_ERROR',sqlerrm);
end;
$$;

revoke all on function private.card_refund_group(bigint,bigint[],bigint[]),private.card_refund_shares(bigint,jsonb),
  private.card_bill_adjustment_balance(uuid,uuid,uuid),private.card_bill_adjustment_source(uuid,uuid),private.card_bill_adjustment_original(uuid,uuid),
  private.card_bill_carry_origin_conflicts(uuid,uuid,uuid),
  private.plan_card_bill_refund(uuid,private.card_bills,jsonb),private.plan_card_bill_fee(uuid,private.card_bills,jsonb),
  private.plan_card_bill_carry(uuid,private.card_bills,jsonb),private.plan_card_bill_adjustment(uuid,jsonb),private.persist_card_bill_fee(uuid,jsonb),
  public.preview_card_bill_adjustment(jsonb),public.record_card_bill_adjustment(jsonb,jsonb,integer,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.preview_card_bill_adjustment(jsonb),public.record_card_bill_adjustment(jsonb,jsonb,integer,uuid,text),
  private.card_bill_adjustment_balance(uuid,uuid,uuid),private.card_bill_adjustment_source(uuid,uuid),private.card_bill_adjustment_original(uuid,uuid),
  private.card_bill_carry_origin_conflicts(uuid,uuid,uuid) to authenticated;

create view public.card_bill_adjustments_read with(security_invoker=true) as
select a.id,a.household_id,a.bill_id,a.item_id,a.kind,a.posting_date,a.cents::text as cents,a.source_bill_id,a.source_transaction_id,a.snapshot,
  review.reason is not null as needs_review,pending.cents::text as pending_cents,review.reason as review_reason,a.created_at
from private.card_bill_adjustments a
join private.card_bills bill on bill.household_id=a.household_id and bill.id=a.bill_id
left join private.card_bill_items item on item.household_id=a.household_id and item.id=a.item_id
cross join lateral(
  select coalesce(sum((p->>'amountCents')::bigint-
    (greatest(0,(p#>>'{approvedDueBefore,0}')::bigint-f.paid_a)+greatest(0,(p#>>'{approvedDueBefore,1}')::bigint-f.paid_b)-
     greatest(0,(p#>>'{approvedDueAfter,0}')::bigint-f.paid_a)-greatest(0,(p#>>'{approvedDueAfter,1}')::bigint-f.paid_b))),0) cents
  from jsonb_array_elements(coalesce(a.snapshot#>'{effect,originals}','[]')) p
  cross join lateral private.card_bill_adjustment_balance(a.household_id,(p->>'obligationId')::uuid) f
) pending
cross join lateral(
  select case
    when a.kind='REFUND' and (a.snapshot->'basis') is distinct from private.card_bill_adjustment_source(a.household_id,a.source_transaction_id) then 'SOURCE_CHANGED'
    when a.kind='FEE' and item.imported_charge_id is not null
      and item.approved_basis is distinct from private.card_bill_charge_basis(a.household_id,bill.imported_bill_id,item.imported_charge_id) then 'SOURCE_CHANGED'
    when exists(select from private.card_bill_refund_parts r where r.household_id=a.household_id and r.adjustment_id=a.id
      and r.obligation_id is distinct from private.card_bill_adjustment_original(a.household_id,r.original_item_id)) then 'TARGET_CHANGED'
    when a.kind='CARRY' and a.obligation_id is distinct from private.card_bill_adjustment_original(a.household_id,a.origin_item_id) then 'TARGET_CHANGED'
    when a.kind='FEE' and item.transaction_id is not null and (a.snapshot#>>'{basis,transactionVersion}')
      is distinct from (select t.version::text from private.bank_transactions t where t.household_id=a.household_id and t.id=item.transaction_id) then 'SOURCE_CHANGED'
    when pending.cents>0 then 'CREDIT_PENDING'
  end as reason
) review;

create view public.card_bill_refund_candidates_read with(security_invoker=true) as
select t.household_id,t.account_id,t.id as transaction_id,t.version,t.civil_date as date,t.original_description as description,t.cents::text as cents,
  (t.cents is null or t.status<>'POSTED' or private.classification_origin_pending(t)) as needs_review
from private.bank_transactions t join private.accounts a on a.household_id=t.household_id and a.id=t.account_id and a.type='CREDIT_CARD'
where t.direction='IN' and t.economic_type in('UNCLASSIFIED','REFUND') and t.import_undone_at is null
  and private.effective_transaction_id(t.household_id,t.id)=t.id and private.active_transfer_id(t.household_id,t.id) is null
  and not exists(select from private.card_bill_adjustments r where r.household_id=t.household_id and r.source_transaction_id=t.id);

alter function private.card_bill_payment_targets(uuid,uuid,uuid) rename to card_bill_payment_targets_before_adjustments;
create function private.card_bill_payment_targets(p_household uuid,p_bill uuid,p_exclude uuid default null)
returns table(item_id uuid,description text,capacity bigint,used bigint,available bigint,obligation_id uuid,obligation_version integer,
  purchase jsonb,reason text,basis jsonb) language sql stable security invoker rows 20 set search_path='' as $$
  with targets as materialized (
    select * from private.card_bill_payment_targets_before_adjustments(p_household,p_bill,p_exclude) with ordinality
      t(item_id,description,capacity,used,available,obligation_id,obligation_version,purchase,reason,basis,ordinal)
  )
  select t.item_id,t.description,
    case when moved.id is not null then 0
      when a.kind='CARRY' then least(t.capacity,t.used+amounts.open)
      when adjusted.value then least(t.capacity,bal.due_a+bal.due_b)
      else t.capacity end,
    t.used,
    case when moved.id is not null then 0
      when a.kind='CARRY' and o.id is null then 0
      when a.kind='CARRY' or adjusted.value then least(t.available,amounts.open)
      else t.available end,
    o.id,o.version,
    case when adjusted.value then jsonb_set(o.snapshot,'{shares}',jsonb_build_array(bal.due_a::text,bal.due_b::text)) else o.snapshot end,
    case when moved.id is not null then 'CARRIED' when a.id is not null and o.id is null then 'ADJUSTMENT_REVIEW'
      when o.id is not null then null else t.reason end,
    case when a.id is not null or moved.id is not null or adjusted.value
      then t.basis||jsonb_build_object('verifiedAdjustmentId',a.id,'carriedTo',moved.bill_id,'approvedDue',jsonb_build_array(bal.due_a::text,bal.due_b::text))
      else t.basis end
  from targets t
  left join private.card_bill_adjustments a on a.household_id=p_household and a.item_id=t.item_id
  left join private.card_bill_adjustments moved on moved.household_id=p_household and moved.source_item_id=t.item_id
  left join private.active_obligations o on o.household_id=p_household and o.id=coalesce(
    case when a.kind='CARRY' then private.card_bill_adjustment_original(p_household,a.origin_item_id)
      when a.kind='FEE' then private.card_bill_adjustment_original(p_household,a.item_id) end,t.obligation_id)
  left join lateral private.card_bill_adjustment_balance(p_household,o.id,p_exclude) bal on true
  cross join lateral(select o.id is not null and bal.due_a+bal.due_b<>o.total_cents as value) adjusted
  cross join lateral(select greatest(0,greatest(0,bal.due_a-bal.paid_a)+greatest(0,bal.due_b-bal.paid_b)-bal.reserved) as open) amounts
  where a.kind is distinct from 'REFUND'
  order by t.ordinal;
$$;
revoke all on function private.card_bill_payment_targets(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.card_bill_payment_targets(uuid,uuid,uuid) to authenticated;

create or replace view public.card_bill_payment_targets_read with(security_invoker=true) as
select b.household_id,b.id as bill_id,t.item_id,t.description,t.capacity::text as capacity_cents,
  t.used::text as used_cents,t.available::text as open_cents,t.obligation_id,t.reason
from private.card_bills b cross join lateral private.card_bill_payment_targets(b.household_id,b.id) t
where t.item_id is not null or t.capacity is null or t.capacity>0 or t.used>0;

create view public.card_bill_adjustment_candidates_read with(security_invoker=true) as
select b.household_id,b.account_id,b.id as bill_id,i.id as item_id,'REFUND'::text as kind,i.description,
  coalesce(b.closing_date,b.due_date) as bill_date,(bal.due_a+bal.due_b)::text as cents,origin.id as obligation_id,i.id as origin_item_id,false as needs_review
from private.card_bills b join private.card_bill_items i on i.household_id=b.household_id and i.bill_id=b.id
join lateral (
  select private.card_bill_adjustment_original(i.household_id,i.id) as id
  where i.transaction_id is not null or exists(select from private.card_bill_adjustments fee
    where fee.household_id=i.household_id and fee.item_id=i.id and fee.kind='FEE')
  offset 0
) origin on origin.id is not null
cross join lateral private.card_bill_adjustment_balance(b.household_id,origin.id) bal
where i.removed_at is null and bal.due_a+bal.due_b>0
union all
select b.household_id,b.account_id,b.id,i.id,'FEE',i.description,coalesce(b.closing_date,b.due_date),i.cents::text,
  private.card_bill_adjustment_original(b.household_id,i.id),null::uuid,i.cents is null
from private.card_bills b join private.card_bill_items i on i.household_id=b.household_id and i.bill_id=b.id
left join private.bank_transactions t on t.household_id=i.household_id and t.id=i.transaction_id
where i.removed_at is null and (i.cents>0 or i.cents is null) and (i.kind='ADJUSTMENT' or t.economic_type='FEE')
  and not exists(select from private.card_bill_adjustments a where a.household_id=i.household_id and a.item_id=i.id offset 0)
union all
select b.household_id,b.account_id,b.id,t.item_id,'CARRY',t.description,coalesce(b.closing_date,b.due_date),t.available::text,
  t.obligation_id,coalesce(a.origin_item_id,t.item_id),
  (private.card_bill_adjustment_original(b.household_id,coalesce(a.origin_item_id,t.item_id)) is distinct from t.obligation_id
    or private.card_bill_carry_origin_conflicts(b.household_id,t.obligation_id,coalesce(a.origin_item_id,t.item_id)))
from private.card_bills b cross join lateral private.card_bill_payment_targets(b.household_id,b.id) t
left join private.card_bill_adjustments a on a.household_id=b.household_id and a.item_id=t.item_id
where t.obligation_id is not null and t.available>0;

revoke all on public.card_bill_adjustments_read,public.card_bill_refund_candidates_read,public.card_bill_adjustment_candidates_read
  from public,anon,authenticated,service_role;
grant select on public.card_bill_adjustments_read,public.card_bill_refund_candidates_read,public.card_bill_adjustment_candidates_read to authenticated;

create or replace function private.provisional_allocations(p_exclude uuid default null)
returns table(id uuid,financed_a bigint,financed_b bigint) language plpgsql stable security definer set search_path='' as $$
declare selected_household uuid;
begin
  select m.household_id into selected_household from public.household_members m where m.user_id=(select auth.uid()) and m.active;
  if selected_household is null or not private.financial_member(selected_household) then return;end if;
  return query
    with provisional as materialized (
      select a.id,a.cents,a.obligation_id,p.projection_order,p.id payment_id,a.card_bill_item_id
      from private.payment_allocations a join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
      where a.household_id=selected_household and p.status='PROVISIONAL' and p.id is distinct from p_exclude
    ), balances as materialized (
      select o.obligation_id,f.due_a,f.due_b,least(f.paid_a,f.due_a) used_a,least(f.paid_b,f.due_b) used_b,
        greatest(0,f.due_a-f.paid_a)+greatest(0,f.due_b-f.paid_b) remaining
      from (select distinct v.obligation_id from provisional v) o
      cross join lateral private.card_bill_adjustment_balance(selected_household,o.obligation_id,p_exclude) f
    ), sums as (
      select v.id,b.due_a,b.due_b,b.used_a,b.used_b,b.remaining,v.cents,
        sum(v.cents) over(partition by v.obligation_id order by v.projection_order,v.payment_id,v.card_bill_item_id,v.id rows unbounded preceding) accumulated
      from provisional v join balances b on b.obligation_id=v.obligation_id
    ), projected as (
      select s.id,private.funded_responsibility(least(s.remaining,s.accumulated)::bigint,s.due_a,s.due_b,s.used_a,s.used_b) next_shares,
        private.funded_responsibility(least(s.remaining,s.accumulated-s.cents)::bigint,s.due_a,s.due_b,s.used_a,s.used_b) prior_shares
      from sums s
    )
    select p.id,p.next_shares[1]-p.prior_shares[1],p.next_shares[2]-p.prior_shares[2] from projected p;
end;
$$;

create or replace view public.payment_allocations_read with(security_invoker=true) as
select a.id,a.household_id,a.payment_id,a.payment_version,a.obligation_id,a.cents::text as cents,
  (case when p.status='PROVISIONAL' and p.version=a.payment_version then f.financed_a else a.financed_a_cents end)::text as financed_a,
  (case when p.status='PROVISIONAL' and p.version=a.payment_version then f.financed_b else a.financed_b_cents end)::text as financed_b,
  a.basis,a.card_bill_item_id,(case when p.status='PROVISIONAL' and p.version=a.payment_version
    then (f.financed_a+f.financed_b)::text end) as projected_cents
from private.payment_allocations a join private.payments p on p.household_id=a.household_id and p.id=a.payment_id
left join private.provisional_allocations() f on f.id=a.id;

create function private.card_bill_projected_contribution(p_amount bigint,p_a bigint,p_b bigint) returns bigint[]
language sql immutable strict security definer set search_path='' as $$
  select private.allocate_pair(p_amount,p_a,p_b);
$$;
revoke all on function private.card_bill_projected_contribution(bigint,bigint,bigint) from public,anon,authenticated,service_role;
grant execute on function private.card_bill_projected_contribution(bigint,bigint,bigint) to authenticated;

create function private.provisional_settlement_balances(p_exclude uuid default null)
returns table(household_id uuid,member_id uuid,cents numeric) language sql stable security invoker rows 2 set search_path='' as $$
with projected as materialized (
  select a.household_id,a.payment_id,a.payment_version,sum(f.financed_a)::bigint as financed_a,sum(f.financed_b)::bigint as financed_b
  from private.provisional_allocations(p_exclude) f join private.payment_allocations a on a.id=f.id
  group by a.household_id,a.payment_id,a.payment_version
), credits as materialized (
  select p.household_id,p.member_a,p.member_b,f.financed_a,f.financed_b,
    private.card_bill_projected_contribution(f.financed_a+f.financed_b,c_a.cents,c_b.cents) applied
  from projected f join private.payments p on p.household_id=f.household_id and p.id=f.payment_id and p.version=f.payment_version
  join private.payment_contributions c_a on c_a.payment_id=p.id and c_a.payment_version=p.version and c_a.member_id=p.member_a
  join private.payment_contributions c_b on c_b.payment_id=p.id and c_b.payment_version=p.version and c_b.member_id=p.member_b
)
select c.household_id,m.member_id,sum(m.cents)
from credits c cross join lateral (values(c.member_a,c.applied[1]-c.financed_a),(c.member_b,c.applied[2]-c.financed_b)) m(member_id,cents)
group by c.household_id,m.member_id;
$$;
revoke all on function private.provisional_settlement_balances(uuid) from public,anon,authenticated,service_role;
grant execute on function private.provisional_settlement_balances(uuid) to authenticated;

create or replace view public.settlement_balances_read with(security_invoker=true) as
select m.household_id,m.id as member_id,
  coalesce((select sum(s.cents) from private.settlement_postings s where s.household_id=m.household_id and s.member_id=m.id),0)::text as confirmed,
  coalesce(p.cents,0)::text as provisional
from public.household_members m left join private.provisional_settlement_balances() p on p.household_id=m.household_id and p.member_id=m.id
where m.active and private.financial_member(m.household_id);

alter function private.payment_reversal_plan(uuid,uuid,text,integer) rename to payment_reversal_plan_before_card_adjustments;
create function private.payment_reversal_plan(p_household uuid,p_id uuid,p_date text,p_version integer) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare plan jsonb;delta jsonb;
begin
  plan:=private.payment_reversal_plan_before_card_adjustments(p_household,p_id,p_date,p_version);
  -- A reversão pode retirar recursos previstos e liberar capacidade para outros relatos.
  select jsonb_agg((coalesce(a.cents,0)-coalesce(b.cents,0))::text order by m.position) into delta
  from jsonb_array_elements_text(plan->'members') with ordinality m(id,position)
  left join private.provisional_settlement_balances() b on b.household_id=p_household and b.member_id=m.id::uuid
  left join private.provisional_settlement_balances(p_id) a on a.household_id=p_household and a.member_id=m.id::uuid;
  return plan||jsonb_build_object('provisionalDelta',delta);
end;
$$;
revoke all on function private.payment_reversal_plan(uuid,uuid,text,integer) from public,anon,authenticated,service_role;

create or replace view public.card_bill_payment_states_read with(security_invoker=true) as
select b.household_id,b.id as bill_id,t.paid::text as paid_cents,t.reserved::text as reserved_cents,
  case when b.total_cents is not null then least(greatest(0,b.total_cents-t.paid-t.reserved),effective.open)::text end as open_cents,
  (t.pending+effective.displaced)::text as pending_cents
from private.card_bills b
cross join lateral (
  select coalesce(sum(p.amount_cents) filter(where p.status='CONFIRMED'),0) as paid,coalesce(sum(p.amount_cents) filter(where p.status='PROVISIONAL'),0) as reserved,
    coalesce(sum((select sum(c.pending_cents) from private.payment_contributions c where c.payment_id=p.id and c.payment_version=p.version)),0) as pending
  from private.payments p where p.household_id=b.household_id and p.card_bill_id=b.id and p.status<>'REVERSED'
) t
cross join lateral (
  select case when exists(select from private.card_bill_adjustments a where a.household_id=b.household_id and (a.bill_id=b.id or a.source_bill_id=b.id))
    or exists(select from private.card_bill_refund_parts r join private.card_bill_items i on i.household_id=r.household_id and i.id=r.original_item_id
      where r.household_id=b.household_id and i.bill_id=b.id)
    then coalesce((select sum(target.available) from private.card_bill_payment_targets(b.household_id,b.id) target),0) end as open,
    coalesce((select sum(a.cents-a.projected_cents::bigint)
      from (select a.cents::bigint,a.projected_cents from public.payment_allocations_read a
        join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
        where p.household_id=b.household_id and p.card_bill_id=b.id and p.status='PROVISIONAL') a),0) displaced
) effective;

create function private.card_adjustment_item_used(p_household uuid,p_items uuid[]) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(select from private.card_bill_adjustments a where a.household_id=p_household
    and (a.item_id=any(p_items) or a.source_item_id=any(p_items) or a.origin_item_id=any(p_items)))
    or exists(select from private.card_bill_refund_parts r where r.household_id=p_household and r.original_item_id=any(p_items));
$$;

create function private.card_adjustment_transaction_used(p_household uuid,p_ids uuid[]) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(select from private.card_bill_adjustments a where a.household_id=p_household and a.source_transaction_id=any(p_ids))
    or private.card_adjustment_item_used(p_household,array(select i.id from private.card_bill_items i where i.household_id=p_household
      and i.transaction_id=any(p_ids)));
$$;

alter function private.plan_card_bill(uuid,jsonb) rename to plan_card_bill_before_adjustments;
create function private.plan_card_bill(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare q jsonb;
begin
  q:=private.plan_card_bill_before_adjustments(p_household,p_payload);
  if q->'removals'<>'[]' and private.card_adjustment_item_used(p_household,array(select (u->>'id')::uuid from jsonb_array_elements(q->'removals') u))
    then raise exception 'O item mantém um estorno, encargo ou saldo carregado vinculado.' using errcode='22023';end if;
  return q;
end;
$$;

alter function private.plan_transfer_link(uuid,jsonb) rename to plan_transfer_link_before_card_adjustments;
create function private.plan_transfer_link(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
begin
  if exists(select from private.card_bill_adjustments a where a.household_id=p_household
    and a.source_transaction_id::text in(p_payload#>>'{outgoing,id}',p_payload#>>'{incoming,id}')) then
    raise exception 'O crédito já tem um estorno vinculado.' using errcode='22023';end if;
  return private.plan_transfer_link_before_card_adjustments(p_household,p_payload);
end;
$$;

alter function private.duplicate_block(uuid,uuid,uuid,boolean) rename to duplicate_block_before_card_adjustments;
create function private.duplicate_block(p_household uuid,p_canonical uuid,p_shadow uuid,p_reversal boolean default false) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
begin
  if private.card_adjustment_transaction_used(p_household,array(select id from private.identity_group(p_household,p_canonical)
    union select id from private.identity_group(p_household,p_shadow))) then
    return jsonb_build_object('code','VALIDATION_ERROR','reason','Um ajuste de fatura mantém esta evidência vinculada.');end if;
  return private.duplicate_block_before_card_adjustments(p_household,p_canonical,p_shadow,p_reversal);
end;
$$;

alter function private.file_undo_preview(uuid,uuid) rename to file_undo_preview_before_card_adjustments;
create function private.file_undo_preview(p_household uuid,p_batch uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare q jsonb;
begin
  q:=private.file_undo_preview_before_card_adjustments(p_household,p_batch);
  if q#>>'{blocked,code}' is distinct from 'PERIOD_CLOSED' and private.card_adjustment_transaction_used(p_household,
    array(select id from private.bank_transactions where household_id=p_household and import_batch_id=p_batch and import_undone_at is null)) then
    return jsonb_set(q,'{blocked}',jsonb_build_object('code','VALIDATION_ERROR','reason','Um ajuste de fatura mantém a origem deste arquivo vinculada.'));
  end if;
  return q;
end;
$$;

alter function private.rule_undo_preview(uuid,uuid) rename to rule_undo_preview_before_card_adjustments;
create function private.rule_undo_preview(p_household uuid,p_id uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
begin
  if exists(select from private.classification_rule_applications a where a.household_id=p_household and a.id=p_id and a.state='APPLIED'
    and private.card_adjustment_transaction_used(p_household,array[a.transaction_id])) then
    raise exception 'Um ajuste de fatura mantém esta classificação vinculada.' using errcode='22023';end if;
  return private.rule_undo_preview_before_card_adjustments(p_household,p_id);
end;
$$;

create function private.guard_card_adjustment_dependency() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if (tg_table_name='card_bill_items' and private.card_adjustment_item_used(old.household_id,array[old.id]))
    or (tg_table_name='bank_transactions' and private.card_adjustment_transaction_used(old.household_id,array[old.id])) then
    raise exception 'Um ajuste de fatura mantém esta origem vinculada.' using errcode='23514';end if;
  return new;
end;
$$;
create trigger guard_card_adjustment_item before update of removed_at on private.card_bill_items
for each row when(new.removed_at is not null) execute function private.guard_card_adjustment_dependency();
create trigger guard_card_adjustment_origin before update of import_undone_at on private.bank_transactions
for each row when(new.import_undone_at is not null) execute function private.guard_card_adjustment_dependency();

revoke all on function private.card_adjustment_item_used(uuid,uuid[]),private.card_adjustment_transaction_used(uuid,uuid[]),
  private.plan_card_bill(uuid,jsonb),private.plan_transfer_link(uuid,jsonb),private.duplicate_block(uuid,uuid,uuid,boolean),
  private.file_undo_preview(uuid,uuid),private.rule_undo_preview(uuid,uuid),private.guard_card_adjustment_dependency()
  from public,anon,authenticated,service_role;

create or replace view public.card_bill_items_read with(security_invoker=true) as
select i.id,i.household_id,i.bill_id,i.kind,i.transaction_id,
  case when i.transaction_id is not null then private.effective_transaction_id(i.household_id,i.transaction_id) end as canonical_id,
  i.description,i.cents::text as cents,i.original_cents::text as original_cents,i.original_currency,i.imported_charge_id,
  i.approved_basis,current.basis as current_basis,
  current.basis is distinct from i.approved_basis or coalesce((current.basis->>'needsReview')::boolean,false) or coalesce(review.needs_review,false) as needs_review,
  coalesce(r.responsibility,
    case when o.snapshot#>>'{shares,0}'='0' then 'PERSONAL_B' when o.snapshot#>>'{shares,1}'='0' then 'PERSONAL_A'
      when o.id is not null then 'SHARED' else 'UNASSIGNED' end) as responsibility,
  coalesce(o.id,r.obligation_id) as obligation_id,coalesce(o.version,r.obligation_version) as obligation_version,i.created_at,i.removed_at
from private.card_bill_items i join private.card_bills b on b.household_id=i.household_id and b.id=i.bill_id
left join public.review_transactions_history_read r on r.household_id=i.household_id and r.id=i.transaction_id
left join lateral(
  select a.id,a.household_id,a.obligation_id from private.card_bill_adjustments a
  where a.household_id=i.household_id and a.item_id=i.id offset 0
) a on true
left join private.active_obligations o on o.household_id=a.household_id and o.id=a.obligation_id
left join lateral(
  select r.needs_review from public.card_bill_adjustments_read r
  where a.id is not null and r.household_id=a.household_id and r.id=a.id offset 0
) review on true
cross join lateral(select case when i.kind='TRANSACTION' then private.card_bill_transaction_basis(i.household_id,i.transaction_id)
  when i.imported_charge_id is not null then private.card_bill_charge_basis(i.household_id,b.imported_bill_id,i.imported_charge_id)
  else i.approved_basis end as basis offset 0) current;
