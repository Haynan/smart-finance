alter table private.payments add column card_bill_id uuid,add column transfer_link_id uuid,
  add check((card_bill_id is null)=(transfer_link_id is null)),
  add foreign key(household_id,card_bill_id) references private.card_bills(household_id,id),
  add foreign key(household_id,transfer_link_id) references private.transfer_links(household_id,id),add unique(transfer_link_id);
alter table private.payment_contributions add column pending_cents bigint not null default 0 check(pending_cents between 0 and cents);
alter table private.payment_allocations drop constraint payment_allocations_basis_check,
  add column card_bill_item_id uuid,
  add check((basis='CASH_PURCHASE' and card_bill_item_id is null) or (basis='OWN_CARD_PAYMENT' and card_bill_item_id is not null)),
  add foreign key(household_id,card_bill_item_id) references private.card_bill_items(household_id,id);
create table private.card_payment_versions(
  household_id uuid not null,payment_id uuid not null,payment_version integer not null check(payment_version>0),
  card_bill_id uuid not null,transfer_link_id uuid not null,bill_version integer not null check(bill_version>0),transfer_version integer not null check(transfer_version>0),
  kind text not null check(kind in('APPLY','REVERSE')),snapshot jsonb not null check(jsonb_typeof(snapshot)='object'),
  event_order bigint generated always as identity,created_at timestamptz not null default clock_timestamp(),
  primary key(payment_id,payment_version),
  foreign key(household_id,payment_id) references private.payments(household_id,id),
  foreign key(household_id,card_bill_id) references private.card_bills(household_id,id),
  foreign key(household_id,transfer_link_id) references private.transfer_links(household_id,id)
);
create index card_payment_versions_bill on private.card_payment_versions(household_id,card_bill_id,event_order desc);
alter table private.card_payment_versions enable row level security;
create policy card_payment_version_read on private.card_payment_versions for select to authenticated using(private.financial_member(household_id));
create trigger immutable_card_payment_version before update or delete on private.card_payment_versions for each row execute function private.immutable_audit();
revoke all on private.card_payment_versions from public,anon,authenticated,service_role;
grant select on private.card_payment_versions to authenticated;
create view public.card_payment_versions_read with(security_invoker=true) as
  select household_id,payment_id,payment_version,card_bill_id,transfer_link_id,bill_version,transfer_version,kind,snapshot,created_at from private.card_payment_versions;
create or replace view public.payments_read with(security_invoker=true) as select id,household_id,transaction_id,amount_cents::text as amount,paid_on,posting_date,
  source,status,member_a,member_b,reported_by,confirmed_by,confirmed_at,version,created_at,card_bill_id,transfer_link_id from private.payments;
create or replace view public.payment_contributions_read with(security_invoker=true) as select household_id,payment_id,payment_version,member_id,
  cents::text as cents,pending_cents::text as pending_cents,(cents-pending_cents)::text as applied_cents from private.payment_contributions;
create or replace view public.payment_allocations_read with(security_invoker=true) as
  select a.id,a.household_id,a.payment_id,a.payment_version,a.obligation_id,a.cents::text as cents,
    (case when p.status='PROVISIONAL' and p.version=a.payment_version then f.financed_a else a.financed_a_cents end)::text as financed_a,
    (case when p.status='PROVISIONAL' and p.version=a.payment_version then f.financed_b else a.financed_b_cents end)::text as financed_b,a.basis,a.card_bill_item_id
  from private.payment_allocations a join private.payments p on p.household_id=a.household_id and p.id=a.payment_id
  left join private.provisional_allocations() f on f.id=a.id;
create view public.card_bill_payment_states_read with(security_invoker=true) as
select b.household_id,b.id as bill_id,t.paid::text as paid_cents,t.reserved::text as reserved_cents,
  case when b.total_cents is not null then greatest(0,b.total_cents-t.paid-t.reserved)::text end as open_cents,t.pending::text as pending_cents
from private.card_bills b cross join lateral (
  select coalesce(sum(p.amount_cents) filter(where p.status='CONFIRMED'),0) as paid,coalesce(sum(p.amount_cents) filter(where p.status='PROVISIONAL'),0) as reserved,
    coalesce(sum((select sum(c.pending_cents) from private.payment_contributions c where c.payment_id=p.id and c.payment_version=p.version)),0) as pending
  from private.payments p where p.household_id=b.household_id and p.card_bill_id=b.id and p.status<>'REVERSED') t;
revoke all on public.card_payment_versions_read,public.card_bill_payment_states_read from public,anon,authenticated,service_role;
grant select on public.card_payment_versions_read,public.card_bill_payment_states_read to authenticated;

create function private.card_bill_hamilton(p_amount bigint,p_weights bigint[]) returns bigint[] language sql immutable strict security invoker set search_path='' as $$
  with weights as (select i,w,sum(w) over() as total from unnest(p_weights) with ordinality q(w,i)),
  portions as (select i,div(p_amount::numeric*w,total)::bigint as floor,mod(p_amount::numeric*w,total) as remainder from weights),
  ranked as (select i,floor,row_number() over(order by remainder desc,i) as rank,p_amount-sum(floor) over() as remaining from portions)
  select array_agg(floor+case when rank<=remaining then 1 else 0 end order by i) from ranked;$$;
create function private.allocate_card_bill_payment(p_amount bigint,p_capacity bigint[],p_used bigint[]) returns bigint[]
language plpgsql immutable security invoker set search_path='' as $$
declare spent bigint;available numeric;deltas bigint[];wanted numeric;
begin
  if p_amount is null or p_amount not between 1 and 999999999999999 or coalesce(cardinality(p_capacity),0)=0
    or cardinality(p_used) is distinct from cardinality(p_capacity) or exists(select from unnest(p_capacity,p_used) t(c,u)
    where c is null or u is null or c not between 0 and 999999999999999 or u not between 0 and c)
    then raise exception 'Base de distribuição inválida.' using errcode='22023';end if;
  select sum(u),sum(c-u) into spent,available from unnest(p_capacity,p_used) q(c,u);
  if p_amount>available then raise exception 'O pagamento excede o saldo distribuível.' using errcode='22023';end if;
  select array_agg(greatest(0,target-u) order by i),sum(greatest(0,target-u)) into deltas,wanted
    from unnest(private.card_bill_hamilton(spent+p_amount,p_capacity),p_used) with ordinality q(target,u,i);
  if wanted=p_amount then return deltas;end if;
  return private.card_bill_hamilton(p_amount,deltas);
end;$$;
revoke all on function private.card_bill_hamilton(bigint,bigint[]),private.allocate_card_bill_payment(bigint,bigint[],bigint[]) from public,anon,authenticated,service_role;

create function private.card_bill_payment_targets(p_household uuid,p_bill uuid,p_exclude uuid default null)
returns table(item_id uuid,description text,capacity bigint,used bigint,available bigint,obligation_id uuid,obligation_version integer,
  purchase jsonb,reason text,basis jsonb) language sql stable security invoker set search_path='' as $$
  with items as materialized (
    select i.id,i.description,i.cents,i.kind,i.created_at,i.transaction_id,i.approved_basis,t.version,t.import_undone_at,
      case when i.kind='TRANSACTION' and t.import_undone_at is null and not private.classification_origin_pending(t)
        and private.effective_transaction_id(t.household_id,t.id)=t.id and t.cents=i.cents and t.direction='OUT' and t.review_state='CONFIRMED'
        and t.economic_type in('EXPENSE','FEE') and graph.n=1 and graph.amount=i.cents then graph.obligation_id end as actual,
      case when i.transaction_id is not null then private.card_bill_provenance(i.household_id,i.transaction_id) end as provenance
    from private.card_bill_items i left join private.bank_transactions t on t.household_id=i.household_id and t.id=i.transaction_id
    left join lateral(select count(*) n,sum(l.cents) amount,min(l.obligation_id::text)::uuid obligation_id from private.active_transaction_obligation_links l
      where l.household_id=i.household_id and l.transaction_id=i.transaction_id) graph on true
    where i.household_id=p_household and i.bill_id=p_bill and i.removed_at is null
  ), targets as (
    select i.id,i.description,i.cents,i.created_at,i.actual,
      case when i.cents is null then 'UNKNOWN_BRL' when i.kind='ADJUSTMENT' then 'ADJUSTMENT' when i.actual is null then 'UNCLASSIFIED' end as reason,
      jsonb_build_object('transactionId',i.transaction_id,'version',i.version,'approvedBasis',i.approved_basis,'provenance',i.provenance) as basis
      from items i
    union all select null,'Diferença de cobertura',case when b.total_cents is not null then greatest(0,b.total_cents-coalesce((select sum(i.cents) from items i where i.cents>0),0))::bigint end,
      null,null,'COVERAGE_GAP',jsonb_build_object('totalCents',b.total_cents::text,'sourceSnapshot',b.source_snapshot)
      from private.card_bills b where b.household_id=p_household and b.id=p_bill
  ), used as materialized (
    select (u->>'itemId')::uuid item_id,sum((u->>'cents')::bigint)::bigint amount from private.payments p join private.card_payment_versions v
    on v.household_id=p.household_id and v.payment_id=p.id and v.payment_version=p.version
    cross join lateral jsonb_array_elements(v.snapshot->'targetUses') u
    where p.household_id=p_household and p.card_bill_id=p_bill and p.status<>'REVERSED' and p.id is distinct from p_exclude group by 1
  ) select i.id,i.description,i.cents,coalesce(u.amount,0),case when i.cents is not null then greatest(0,i.cents-coalesce(u.amount,0)) end,
    o.id,o.version,o.snapshot,i.reason,i.basis from targets i left join used u on u.item_id is not distinct from i.id
    left join private.active_obligations o on o.household_id=p_household and o.id=i.actual order by i.created_at nulls last,i.id;$$;
revoke all on function private.card_bill_payment_targets(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.card_bill_payment_targets(uuid,uuid,uuid) to authenticated;
create view public.card_bill_payment_targets_read with(security_invoker=true) as select b.household_id,b.id as bill_id,t.item_id,t.description,
  t.capacity::text as capacity_cents,t.used::text as used_cents,t.available::text as open_cents,t.obligation_id,t.reason
  from private.card_bills b cross join lateral private.card_bill_payment_targets(b.household_id,b.id) t
  where t.item_id is not null or t.capacity is null or t.capacity>0 or t.used>0;
revoke all on public.card_bill_payment_targets_read from public,anon,authenticated,service_role;
grant select on public.card_bill_payment_targets_read to authenticated;

create function private.card_bill_payment_evidence(p_household uuid,p_link private.transfer_links,p_card uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare legs jsonb:='{}'; proof jsonb; allowed boolean; t private.bank_transactions; a private.accounts; side text; leg_id uuid; evidence jsonb;
begin
  if p_link.kind is distinct from 'CARD_PAYMENT' or p_link.state='REVERSED' or p_link.outgoing_transaction_id is null then
    raise exception 'Localize a saída efetiva desta quitação.' using errcode='22023';end if;
  foreach side in array array['outgoing','incoming'] loop
    leg_id:=case when side='outgoing' then p_link.outgoing_transaction_id else p_link.incoming_transaction_id end;
    evidence:=null;
    if leg_id is not null then
      select * into strict t from private.bank_transactions where household_id=p_household and id=leg_id;
      select * into strict a from private.accounts where household_id=p_household and id=t.account_id;
      if private.effective_transaction_id(p_household,t.id)<>t.id or private.classification_origin_pending(t) or t.import_undone_at is not null
        or t.cents is distinct from p_link.cents or t.currency<>'BRL' or t.cents<=0
        or private.transfer_basis(p_household,t.id) is distinct from (case when side='outgoing' then p_link.outgoing_basis else p_link.incoming_basis end)
        or (side='outgoing' and (a.type not in('BANK','CASH') or t.direction<>'OUT')) or (side='incoming' and (a.id<>p_card or t.direction<>'IN')) then
        raise exception 'Revise as contas, o valor e a identidade das duas faces.' using errcode='22023';end if;
      evidence:=jsonb_build_object('id',t.id,'version',t.version,'accountId',a.id,'accountType',a.type,'source',t.source,'status',t.status,'date',t.civil_date,'cents',t.cents::text);
      if side='outgoing' then
        select coalesce(jsonb_agg(s.id order by s.id),'[]') into proof from private.identity_group(p_household,t.id) g
          join private.bank_transactions s on s.household_id=p_household and s.id=g.id
          where s.account_id=a.id and s.cents=t.cents and s.direction='OUT' and s.status='POSTED' and s.import_undone_at is null
          and ((s.source='PLUGGY' and exists(select from private.external_transaction_refs e where e.household_id=p_household and e.transaction_id=s.id
            and e.source_missing_at is null and e.pending_revision is null)) or (s.source in('CSV','OFX') and exists(select from private.import_rows r
            join private.import_batches b on b.household_id=p_household and b.id=r.batch_id and b.state='COMPLETE'
            where r.household_id=p_household and r.transaction_id=s.id and r.pending_revision is null)));
        allowed:=(a.type='CASH' and t.source='MANUAL') or (a.type='BANK' and proof<>'[]');
      end if;
    end if;
    legs:=legs||jsonb_build_object(side,evidence);
  end loop;
  return legs||jsonb_build_object('accountType',legs#>>'{outgoing,accountType}','proofIds',proof,'confirmable',allowed);
end;$$;
revoke all on function private.card_bill_payment_evidence(uuid,private.transfer_links,uuid) from public,anon,authenticated,service_role;

create function private.plan_card_bill_distribution(p_household uuid,b private.card_bills,p private.payments,p_payload jsonb,
  p_members uuid[],p_amount bigint,old_snapshot jsonb) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare distribution jsonb:=p_payload->'distribution'; review boolean:=p_payload->>'operation'='REVIEW_PENDING'; confirmed boolean:=(p_payload->>'confirmed')::boolean;
  targets jsonb; signature jsonb; last_event private.card_payment_versions; capacities bigint[]:='{}'; used bigint[]:='{}'; portions bigint[]; t jsonb;
  ordinal integer:=0; target_key uuid; old_alloc jsonb; old_pending bigint; gap_spent bigint:=0; gap_reserved bigint:=0; implicit_gap bigint;
  selected bigint; assigned bigint; known bigint; kept bigint; extra bigint; pending_amount bigint; weight_a bigint;weight_b bigint;
  prev_a bigint;prev_b bigint;occupied_a bigint;occupied_b bigint; funded_a bigint;funded_b bigint; reserved bigint; projected bigint[]; extra_pair bigint[]; financed bigint[];
  a bigint:=0;b_share bigint:=0; assigned_total bigint:=0; increment_total bigint:=0;applied bigint[];credits bigint[]; c_a bigint;c_b bigint;
  allocations jsonb:='[]'; pending jsonb:='[]'; uses jsonb:='[]'; allocation_basis jsonb:='[]'; mode text:=distribution->>'mode';
begin
  if jsonb_typeof(distribution) is distinct from 'object' or distribution-array['mode','targets']<>'{}'::jsonb or coalesce(mode,'') not in('PROPORTIONAL','EXPLICIT')
    or jsonb_typeof(distribution->'targets') is distinct from 'array' then raise exception 'Distribuição inválida.' using errcode='22023';end if;
  if (mode='PROPORTIONAL' and (review or distribution->'targets'<>'[]')) or (mode='EXPLICIT' and distribution->'targets'='[]') then
    raise exception 'Escolha explicitamente os alvos elegíveis.' using errcode='22023';end if;
  select jsonb_agg(jsonb_build_object('itemId',item_id,'description',description,'capacityCents',capacity::text,'usedCents',used_amount::text,
      'openCents',available::text,'obligationId',obligation_id,'obligationVersion',obligation_version,'purchase',purchase,'reason',reason,'basis',basis) order by n),
    jsonb_agg(jsonb_build_array(item_id,capacity::text,obligation_id,obligation_version,basis) order by n)
    into targets,signature from private.card_bill_payment_targets(p_household,b.id,case when not review then p.id end) with ordinality
    q(item_id,description,capacity,used_amount,available,obligation_id,obligation_version,purchase,reason,basis,n);
  if mode='EXPLICIT' then
    if exists(select from jsonb_array_elements(distribution->'targets') x where jsonb_typeof(x)<>'object' or x-array['itemId','cents']<>'{}'::jsonb
      or not(x ?& array['itemId','cents']) or jsonb_typeof(x->'itemId') not in('string','null') or jsonb_typeof(x->'cents') is distinct from 'string'
      or coalesce(x->>'cents','') !~ '^[1-9][0-9]{0,14}$' or not exists(select from jsonb_array_elements(targets) z where z->'itemId'=x->'itemId'))
      or exists(select from jsonb_array_elements(distribution->'targets') x group by x->'itemId' having count(*)>1) then raise exception 'Confira os alvos e seus valores explícitos.' using errcode='22023';end if;
    if not review and (select sum((x->>'cents')::bigint) from jsonb_array_elements(distribution->'targets') x)<>p_amount then raise exception 'A distribuição precisa somar a saída inteira.' using errcode='22023';end if;
  elsif b.total_cents is null or b.total_cents<=0 or exists(select from jsonb_array_elements(targets) x where (x->>'capacityCents')::bigint<0)
    or (select sum((x->>'capacityCents')::bigint) from jsonb_array_elements(targets) x where x->>'itemId' is not null)>b.total_cents then
    raise exception 'A cobertura exige distribuição explícita da saída.' using errcode='22023';end if;
  select * into last_event from private.card_payment_versions v where v.household_id=p_household and v.card_bill_id=b.id order by v.event_order desc limit 1;
  for t in select value from jsonb_array_elements(targets) loop
    ordinal:=ordinal+1;
    if mode='PROPORTIONAL' and last_event.kind='APPLY' and last_event.snapshot#>>'{distribution,mode}'='PROPORTIONAL'
      and last_event.snapshot->'structure' = signature and p.id is null then
      capacities:=array_append(capacities,coalesce((last_event.snapshot->'allocationBasis'->(ordinal-1)->>'capacityCents')::bigint,0));
      used:=array_append(used,capacities[ordinal]-coalesce((t->>'openCents')::bigint,0));
    else
      capacities:=array_append(capacities,coalesce((t->>'openCents')::bigint,0)); used:=array_append(used,0::bigint);
    end if;
    allocation_basis:=allocation_basis||jsonb_build_array(jsonb_build_object('itemId',t->'itemId','capacityCents',case when t->>'capacityCents' is not null then capacities[ordinal]::text end,
      'usedCents',used[ordinal]::text));
  end loop;
  if mode='PROPORTIONAL' then portions:=private.allocate_card_bill_payment(p_amount,capacities,used);end if;
  if review then select coalesce(sum((x->>'cents')::bigint),0) into gap_reserved from jsonb_array_elements(old_snapshot->'pendingTargets') x where x->>'itemId' is null;end if;
  ordinal:=0;
  for t in select value from jsonb_array_elements(targets) loop
    ordinal:=ordinal+1;target_key:=(t->>'itemId')::uuid;old_alloc:=null;old_pending:=0;gap_spent:=coalesce(gap_spent,0);
    if mode='PROPORTIONAL' then selected:=portions[ordinal];else
      select coalesce(sum((x->>'cents')::bigint),0) into selected from jsonb_array_elements(distribution->'targets') x where x->'itemId'=t->'itemId';
    end if;
    if review then
      select x into old_alloc from jsonb_array_elements(old_snapshot->'allocations') x where x->'itemId'=t->'itemId';
      select coalesce(sum((x->>'cents')::bigint),0) into old_pending from jsonb_array_elements(old_snapshot->'pendingTargets') x where x->'itemId'=t->'itemId';
      if old_alloc is not null and (old_alloc->'obligationId' is distinct from t->'obligationId' or old_alloc->'obligationVersion' is distinct from t->'obligationVersion')
        then raise exception 'A aprovação previamente financiada mudou.' using errcode='40001';end if;
      if selected>0 and t->>'obligationId' is null then raise exception 'A pendência selecionada ainda não tem responsabilidade aprovada.' using errcode='22023';end if;
      kept:=coalesce((old_alloc->>'cents')::bigint,0);
      implicit_gap:=greatest(0,selected-old_pending);gap_spent:=gap_spent+implicit_gap;
      if gap_spent>gap_reserved then raise exception 'A revisão não pode usar a reserva de outro item.' using errcode='22023';end if;
      known:=kept+selected;pending_amount:=greatest(0,old_pending-selected);
      if target_key is null then pending_amount:=pending_amount-gap_spent;end if;
      assigned:=known+pending_amount;increment_total:=increment_total+selected;
    else
      assigned:=selected;known:=case when t->>'obligationId' is null then 0 else assigned end;kept:=0;pending_amount:=assigned-known;
    end if;
    if assigned=0 then continue;end if;
    -- A revisão mantém o uso já registrado no alvo. Só a reserva que chega de outro alvo consome saldo novo.
    if assigned<0 or (target_key is not null and (t->>'openCents' is null or assigned-kept-old_pending>(t->>'openCents')::bigint)) then
      raise exception 'O alvo não possui saldo BRL para o valor. Identifique o restante como pendente de cobertura.' using errcode='22023';end if;
    assigned_total:=assigned_total+assigned;
    uses:=uses||jsonb_build_array(jsonb_build_object('itemId',target_key,'cents',assigned::text));
    if pending_amount>0 then pending:=pending||jsonb_build_array(jsonb_build_object('itemId',target_key,'cents',pending_amount::text,'reason',coalesce(t->>'reason','UNCLASSIFIED')));end if;
    if known=0 then continue;end if;
    if t#>'{purchase,members}' is distinct from to_jsonb(p_members) then raise exception 'A composição do item diverge dos integrantes.' using errcode='22023';end if;
    weight_a:=(t#>>'{purchase,shares,0}')::bigint;weight_b:=(t#>>'{purchase,shares,1}')::bigint;
    prev_a:=coalesce((old_alloc#>>'{financed,0}')::bigint,0);prev_b:=coalesce((old_alloc#>>'{financed,1}')::bigint,0);
    select coalesce(sum(v.financed_a_cents) filter(where pay.status='CONFIRMED'),0),coalesce(sum(v.financed_b_cents) filter(where pay.status='CONFIRMED'),0),
      coalesce(sum(v.cents) filter(where pay.status='PROVISIONAL'),0)
      into funded_a,funded_b,reserved from private.payment_allocations v join private.payments pay on pay.id=v.payment_id and pay.version=v.payment_version
      where v.household_id=p_household and v.obligation_id=(t->>'obligationId')::uuid and pay.status<>'REVERSED' and pay.id is distinct from p.id;
    -- Todos os itens da mesma obrigação compartilham o rateio, inclusive os preservados que aparecem depois deste.
    select funded_a+coalesce(sum((x#>>'{additional,0}')::bigint),0),funded_b+coalesce(sum((x#>>'{additional,1}')::bigint),0) into funded_a,funded_b
      from jsonb_array_elements(allocations) x where x->'obligationId'=t->'obligationId';
    if review then
      select funded_a+coalesce(sum((x#>>'{financed,0}')::bigint),0)-prev_a,funded_b+coalesce(sum((x#>>'{financed,1}')::bigint),0)-prev_b into funded_a,funded_b
        from jsonb_array_elements(old_snapshot->'allocations') x where x->'obligationId'=t->'obligationId';
    end if;
    -- Um estorno pode deixar crédito histórico para um integrante e responsabilidade aberta para o outro.
    funded_a:=least(funded_a,weight_a);funded_b:=least(funded_b,weight_b);
    occupied_a:=least(prev_a,weight_a-funded_a);occupied_b:=least(prev_b,weight_b-funded_b);
    extra:=known-kept;
    reserved:=least(reserved,weight_a+weight_b-funded_a-funded_b-occupied_a-occupied_b);
    if extra>weight_a+weight_b-funded_a-funded_b-occupied_a-occupied_b-reserved then raise exception 'O saldo da obrigação não cobre a alocação.' using errcode='22023';end if;
    if not confirmed and reserved>0 then projected:=private.funded_responsibility(reserved,weight_a,weight_b,funded_a,funded_b);funded_a:=funded_a+projected[1];funded_b:=funded_b+projected[2];end if;
    extra_pair:=private.funded_responsibility(extra,weight_a,weight_b,funded_a+occupied_a,funded_b+occupied_b);
    financed:=array[prev_a+extra_pair[1],prev_b+extra_pair[2]];a:=a+financed[1];b_share:=b_share+financed[2];
    allocations:=allocations||jsonb_build_array(jsonb_build_object('itemId',target_key,'obligationId',t->'obligationId','obligationVersion',t->'obligationVersion',
      'cents',known::text,'approved',t#>'{purchase,shares}','fundedBefore',jsonb_build_array(funded_a::text,funded_b::text),
      'preserved',jsonb_build_array(prev_a::text,prev_b::text),'additional',jsonb_build_array(extra_pair[1]::text,extra_pair[2]::text),
      'financed',jsonb_build_array(financed[1]::text,financed[2]::text),'basis','OWN_CARD_PAYMENT','description',t->>'description'));
  end loop;
  if assigned_total<>p_amount or (review and increment_total=0) then raise exception 'A saída integral deve permanecer explicada por itens e pendências.' using errcode='22023';end if;
  c_a:=(p_payload#>>'{contributions,0}')::bigint;c_b:=(p_payload#>>'{contributions,1}')::bigint;
  if review then prev_a:=(old_snapshot#>>'{appliedContributions,0}')::bigint;prev_b:=(old_snapshot#>>'{appliedContributions,1}')::bigint;
    applied:=private.funded_responsibility(a+b_share-prev_a-prev_b,c_a,c_b,prev_a,prev_b);applied:=array[prev_a+applied[1],prev_b+applied[2]];
  else applied:=private.allocate_pair(a+b_share,c_a,c_b);end if;
  credits:=private.contribution_credits(applied[1],applied[2],a,b_share);
  return jsonb_build_object('structure',signature,'allocationBasis',allocation_basis,'targetUses',uses,'allocations',allocations,'pendingTargets',pending,
    'appliedContributions',jsonb_build_array(applied[1]::text,applied[2]::text),'pendingContributions',jsonb_build_array((c_a-applied[1])::text,(c_b-applied[2])::text),
    'responsibility',jsonb_build_array(a::text,b_share::text),'credits',jsonb_build_array(credits[1]::text,credits[2]::text));
end;$$;
revoke all on function private.plan_card_bill_distribution(uuid,private.card_bills,private.payments,jsonb,uuid[],bigint,jsonb) from public,anon,authenticated,service_role;

create function private.plan_card_bill_payment(p_household uuid,x jsonb) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare keys text[]:=array['operation','billId','billVersion','transferId','transferVersion','paymentId','paymentVersion','postingDate','confirmed','contributions','distribution'];
  b private.card_bills;l private.transfer_links;p private.payments;e jsonb;old_snapshot jsonb;people uuid[];v jsonb;posting date;day date; amount bigint;
  approved jsonb;state jsonb;paid bigint;reserved bigint;review boolean;confirmed boolean;
begin
  if jsonb_typeof(x) is distinct from 'object' or x-keys<>'{}'::jsonb or not(x ?& keys) or coalesce(x->>'operation','') not in('RECORD','REVIEW_PENDING')
    or jsonb_typeof(x->'confirmed') is distinct from 'boolean' or jsonb_typeof(x->'paymentId') not in('string','null')
    or jsonb_typeof(x->'contributions') is distinct from 'array' or coalesce(x->>'postingDate','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    then raise exception 'Revise os dados da quitação.' using errcode='22023';end if;
  foreach v in array array[x->'billVersion',x->'transferVersion',x->'paymentVersion'] loop
    if jsonb_typeof(v) is distinct from 'number' or v::text !~ '^(0|[1-9][0-9]*)$' then raise exception 'Versão inválida.' using errcode='22023';end if;
  end loop;
  if jsonb_array_length(x->'contributions')<>2 or exists(select from jsonb_array_elements(x->'contributions') z where jsonb_typeof(z)<>'string' or (z#>>'{}') !~ '^(0|[1-9][0-9]{0,14})$')
    then raise exception 'Informe as duas contribuições em centavos.' using errcode='22023';end if;
  select * into b from private.card_bills where household_id=p_household and id=(x->>'billId')::uuid;
  if not found then raise exception 'Fatura indisponível.' using errcode='42501';end if;
  select * into l from private.transfer_links where household_id=p_household and id=(x->>'transferId')::uuid;
  if not found then raise exception 'Transferência indisponível.' using errcode='42501';end if;
  if b.version<>(x->>'billVersion')::integer or l.version<>(x->>'transferVersion')::integer then raise exception 'Fatura ou transferência alterada.' using errcode='40001';end if;
  e:=private.card_bill_payment_evidence(p_household,l,b.account_id);amount:=l.cents;day:=(e#>>'{outgoing,date}')::date;posting:=(x->>'postingDate')::date;
  review:=x->>'operation'='REVIEW_PENDING';confirmed:=(x->>'confirmed')::boolean;
  if confirmed and not (e->>'confirmable')::boolean then raise exception 'Sem prova de débito confirmado. Registre como provisório ou confira a origem.' using errcode='22023';end if;
  if (x#>>'{contributions,0}')::bigint+(x#>>'{contributions,1}')::bigint<>amount then raise exception 'As contribuições devem somar a saída inteira.' using errcode='22023';end if;
  select * into p from private.payments where household_id=p_household and transaction_id=l.outgoing_transaction_id;
  if p.id is distinct from (x->>'paymentId')::uuid or coalesce(p.version,0)<>(x->>'paymentVersion')::integer then raise exception 'O pagamento mudou.' using errcode='40001';end if;
  if p.id is not null then
    if p.card_bill_id is null or p.paid_on<>day or p.amount_cents<>amount then raise exception 'A origem e o valor do desembolso são imutáveis.' using errcode='22023';end if;
    if p.status<>'REVERSED' and (p.card_bill_id<>b.id or p.transfer_link_id<>l.id) then raise exception 'Reverta o pagamento antes de corrigir o contexto.' using errcode='22023';end if;
    select cv.snapshot into old_snapshot from private.card_payment_versions cv where cv.payment_id=p.id and cv.kind='APPLY' order by cv.payment_version desc limit 1;
  end if;
  if review then
    if p.status is distinct from 'CONFIRMED' or not confirmed
      or old_snapshot->'contributions' is distinct from x->'contributions' or old_snapshot->'pendingTargets'='[]' then
      raise exception 'A revisão exige pagamento confirmado com pendência e preserva suas contribuições.' using errcode='22023';end if;
  elsif p.status='CONFIRMED' or (p.status='PROVISIONAL' and not confirmed) then raise exception 'Pagamento ativo: revise suas pendências ou reverta antes de reaplicar.' using errcode='22023';end if;
  if exists(select from public.period_closures c where c.household_id=p_household and c.reopened_at is null and
    (c.period=date_trunc('month',posting)::date or (p.id is null and c.period=date_trunc('month',day)::date))) then raise exception 'Competência de gravação fechada.' using errcode='P0002';end if;
  if b.imported_bill_id is not null and not exists(select from private.imported_bills f where f.household_id=p_household and f.id=b.imported_bill_id
    and private.card_bill_source(f.data)=b.source_snapshot) then raise exception 'Reconfira os dados importados da fatura.' using errcode='40001';end if;
  select array_agg(m.id order by m.member_order) into people from public.household_members m where m.household_id=p_household and m.active;
  if cardinality(people) is distinct from 2 then raise exception 'Confira os dois integrantes.' using errcode='22023';end if;
  approved:=private.plan_card_bill_distribution(p_household,b,p,x,people,amount,old_snapshot);
  select jsonb_build_object('paidCents',s.paid_cents,'reservedCents',s.reserved_cents,'openCents',s.open_cents) into state
    from public.card_bill_payment_states_read s where s.household_id=p_household and s.bill_id=b.id;
  paid:=(state->>'paidCents')::bigint+case when confirmed then amount else 0 end-case when p.status='CONFIRMED' then amount else 0 end;
  reserved:=(state->>'reservedCents')::bigint+case when not confirmed then amount else 0 end-case when p.status='PROVISIONAL' then amount else 0 end;
  return x||approved||jsonb_build_object('contextBefore',case when p.id is not null then jsonb_build_object('billId',p.card_bill_id,'transferId',p.transfer_link_id) end,
    'transactionId',l.outgoing_transaction_id,'transactionVersion',e#>'{outgoing,version}','incomingId',l.incoming_transaction_id,'evidence',e,
    'members',to_jsonb(people),'amountCents',amount::text,'paidOn',day,'before',state,'after',jsonb_build_object('paidCents',paid::text,'reservedCents',reserved::text,
      'openCents',case when state->>'openCents' is not null then greatest(0,(state->>'openCents')::bigint-
        case when p.status in('CONFIRMED','PROVISIONAL') then 0 else amount end)::text end));
end;$$;
create function public.preview_card_bill_payment(p_payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor public.household_members;plan jsonb;
begin
  actor:=private.duplicate_actor();plan:=private.plan_card_bill_payment(actor.household_id,p_payload);
  return jsonb_build_object('ok',true,'data',plan,'version',greatest(1,(plan->>'paymentVersion')::integer),'correlationId',gen_random_uuid());
exception when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Fatura ou pagamento indisponível.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when serialization_failure then return private.sync_error('VERSION_CONFLICT','A composição da fatura ou a origem mudou.');
  when no_data_found then return private.sync_error('PERIOD_CLOSED','Uma competência de gravação está fechada.');
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation or not_null_violation then return private.sync_error('VALIDATION_ERROR','Revise os dados da quitação.');
end;$$;
revoke all on function private.plan_card_bill_payment(uuid,jsonb),public.preview_card_bill_payment(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.preview_card_bill_payment(jsonb) to authenticated;

create function private.card_payment_reversed() returns trigger language plpgsql security definer set search_path='' as $$
begin
  insert into private.card_payment_versions(household_id,payment_id,payment_version,card_bill_id,transfer_link_id,bill_version,transfer_version,kind,snapshot)
  select old.household_id,old.id,new.version,v.card_bill_id,v.transfer_link_id,v.bill_version,v.transfer_version,'REVERSE',
    jsonb_build_object('reversesVersion',old.version,'postingDate',new.posting_date,'billId',v.card_bill_id,'transferId',v.transfer_link_id)
    from private.card_payment_versions v where v.payment_id=old.id and v.payment_version=old.version and v.kind='APPLY';
  if not found then raise exception 'A geração de aplicação está incompleta.' using errcode='23514';end if;
  return new;
end;$$;
create trigger card_payment_reverse_snapshot after update on private.payments for each row when(new.status='REVERSED' and old.card_bill_id is not null)
  execute function private.card_payment_reversed();
create function private.card_payment_context_guard() returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if (old.card_bill_id is null)<>(new.card_bill_id is null) or (old.status<>'REVERSED' and (old.card_bill_id,old.transfer_link_id) is distinct from (new.card_bill_id,new.transfer_link_id))
    then raise exception 'Reverta o pagamento antes de corrigir a fatura ou o vínculo.' using errcode='23514';end if;
  return new;
end;$$;
create trigger card_payment_context before update of card_bill_id,transfer_link_id on private.payments for each row execute function private.card_payment_context_guard();

create function public.record_card_bill_payment(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;q jsonb;old private.payments;payment_id uuid;gen integer;posting date;confirmed boolean;target_status text;
  member_a uuid;member_b uuid;allocation jsonb;saved private.operation_keys;fingerprint text;result jsonb;correlation uuid:=gen_random_uuid();
begin
  actor:=private.duplicate_actor();
  if p_key is null or p_version is null or p_version<0 or p_reason is null or length(btrim(p_reason)) not between 3 and 500
    then raise exception 'Revise o motivo e a versão do pagamento.' using errcode='22023';end if;
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada.' using errcode='42501';end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys k where k.household_id=actor.household_id and k.actor_id=actor.id and k.operation='record_card_bill_payment' and k.key=p_key;
  if found then if saved.payload_hash=fingerprint then return saved.result;end if;raise exception 'Chave reutilizada.' using errcode='P0004';end if;
  q:=private.plan_card_bill_payment(actor.household_id,p_payload);
  if q is distinct from p_preview or p_version<>(q->>'paymentVersion')::integer then raise exception 'Prévia alterada.' using errcode='40001';end if;
  posting:=(q->>'postingDate')::date;confirmed:=(q->>'confirmed')::boolean;target_status:=case when confirmed then 'CONFIRMED' else 'PROVISIONAL' end;
  member_a:=(q#>>'{members,0}')::uuid;member_b:=(q#>>'{members,1}')::uuid;gen:=p_version+1;
  payment_id:=(q->>'paymentId')::uuid;
  if payment_id is not null then
    select * into strict old from private.payments p where p.household_id=actor.household_id and p.id=payment_id;
    if q->>'operation'='REVIEW_PENDING' then
      if old.status='CONFIRMED' then
        insert into private.settlement_postings(household_id,payment_id,payment_version,member_id,cents,posting_date,kind,reverses)
          select s.household_id,s.payment_id,gen,s.member_id,-s.cents,posting,'REVERSE',s.id from private.settlement_postings s
          where s.household_id=actor.household_id and s.payment_id=old.id and s.payment_version=old.version and s.kind='APPLY';
      end if;
      update private.payments set status='REVERSED',posting_date=posting,version=gen,updated_at=clock_timestamp() where id=old.id;gen:=gen+1;
    end if;
    update private.payments set card_bill_id=(q->>'billId')::uuid,transfer_link_id=(q->>'transferId')::uuid,status=target_status,
      posting_date=posting,confirmed_by=case when confirmed then actor.id end,confirmed_at=case when confirmed then clock_timestamp() end,version=gen,updated_at=clock_timestamp()
      where id=old.id;
  else
    insert into private.payments(household_id,transaction_id,amount_cents,paid_on,posting_date,status,member_a,member_b,reported_by,confirmed_by,confirmed_at,card_bill_id,transfer_link_id)
      values(actor.household_id,(q->>'transactionId')::uuid,(q->>'amountCents')::bigint,(q->>'paidOn')::date,posting,target_status,member_a,member_b,actor.id,
        case when confirmed then actor.id end,case when confirmed then clock_timestamp() end,(q->>'billId')::uuid,(q->>'transferId')::uuid) returning id into payment_id;
  end if;
  insert into private.card_payment_versions(household_id,payment_id,payment_version,card_bill_id,transfer_link_id,bill_version,transfer_version,kind,snapshot)
    values(actor.household_id,payment_id,gen,(q->>'billId')::uuid,(q->>'transferId')::uuid,(q->>'billVersion')::integer,(q->>'transferVersion')::integer,'APPLY',q);
  for allocation in select value from jsonb_array_elements(q->'allocations') loop
    insert into private.payment_allocations(household_id,payment_id,payment_version,obligation_id,cents,financed_a_cents,financed_b_cents,basis,card_bill_item_id)
      values(actor.household_id,payment_id,gen,(allocation->>'obligationId')::uuid,(allocation->>'cents')::bigint,(allocation#>>'{financed,0}')::bigint,
        (allocation#>>'{financed,1}')::bigint,'OWN_CARD_PAYMENT',(allocation->>'itemId')::uuid);
  end loop;
  insert into private.payment_contributions(household_id,payment_id,payment_version,member_id,cents,pending_cents)
    select actor.household_id,payment_id,gen,(q->'members'->>i)::uuid,(q->'contributions'->>i)::bigint,(q->'pendingContributions'->>i)::bigint from generate_series(0,1) i;
  if confirmed then
    insert into private.settlement_postings(household_id,payment_id,payment_version,member_id,cents,posting_date,kind)
      select actor.household_id,payment_id,gen,(q->'members'->>i)::uuid,(q->'credits'->>i)::bigint,posting,'APPLY' from generate_series(0,1) i;
  end if;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(actor.household_id,actor.id,'card_bill_payment.'||lower(q->>'operation'),payment_id,jsonb_build_object('before',q->'before','after',q),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',payment_id),'version',gen,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'record_card_bill_payment',p_key,fingerprint,result);
  return result;
exception when insufficient_privilege or foreign_key_violation then return private.sync_error('FORBIDDEN','Fatura ou pagamento indisponível.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT','A composição da fatura ou a origem mudou.');
  when no_data_found then return private.sync_error('PERIOD_CLOSED','Uma competência de gravação está fechada.');
  when assert_failure then return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já pertence a outra confirmação.');
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation or not_null_violation then return private.sync_error('VALIDATION_ERROR','Revise os dados da quitação.');
end;$$;
revoke all on function private.card_payment_reversed(),private.card_payment_context_guard(),public.record_card_bill_payment(jsonb,jsonb,integer,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.record_card_bill_payment(jsonb,jsonb,integer,uuid,text) to authenticated;

alter table private.payment_allocations drop constraint payment_allocations_payment_id_payment_version_obligation_i_key;
create unique index direct_allocation_generation on private.payment_allocations(payment_id,payment_version,obligation_id) where card_bill_item_id is null;
create unique index card_allocation_generation on private.payment_allocations(payment_id,payment_version,card_bill_item_id) where card_bill_item_id is not null;

create or replace function private.check_payment_graph() returns trigger language plpgsql security definer set search_path='' as $$
declare ids uuid[];item uuid;entry private.payments;gen integer;contributed numeric;pending numeric;allocated numeric;funded_a numeric;funded_b numeric;counted integer;obligation private.obligations;
begin
  if tg_table_name='payments' then ids:=array[case when tg_op<>'INSERT' then old.id end,case when tg_op<>'DELETE' then new.id end];
  else ids:=array[case when tg_op<>'INSERT' then old.payment_id end,case when tg_op<>'DELETE' then new.payment_id end];end if;
  for item in select distinct unnest(ids) loop
    select * into entry from private.payments p where p.id=item;if not found then continue;end if;
    if not exists(select 1 from private.payment_contributions c where c.payment_id=item) then raise exception 'Pagamento exige contribuições e alocações' using errcode='23514';end if;
    for gen in select c.payment_version from private.payment_contributions c where c.payment_id=item union select a.payment_version from private.payment_allocations a where a.payment_id=item loop
      select count(*),sum(c.cents),sum(c.pending_cents) into counted,contributed,pending from private.payment_contributions c where c.payment_id=item and c.payment_version=gen;
      select coalesce(sum(a.cents),0),coalesce(sum(a.financed_a_cents),0),coalesce(sum(a.financed_b_cents),0) into allocated,funded_a,funded_b from private.payment_allocations a where a.payment_id=item and a.payment_version=gen;
      if gen>entry.version or counted<>2 or contributed is distinct from entry.amount_cents::numeric or allocated+pending is distinct from contributed
        or (entry.card_bill_id is null and (pending<>0 or exists(select from private.payment_allocations a where a.payment_id=item and a.payment_version=gen and a.basis<>'CASH_PURCHASE')))
        or (entry.card_bill_id is not null and not exists(select from private.card_payment_versions v where v.payment_id=item and v.payment_version=gen and v.kind='APPLY'))
        or exists(select 1 from private.payment_contributions c where c.payment_id=item and c.payment_version=gen and c.member_id not in(entry.member_a,entry.member_b)) then
        raise exception 'Pagamento, contribuições e alocações devem conservar o valor' using errcode='23514';end if;
      if exists(select 1 from private.settlement_postings s where s.payment_id=item and s.payment_version=gen and s.kind='APPLY') and exists(
        select 1 from private.settlement_postings s join private.payment_contributions c on c.payment_id=s.payment_id and c.payment_version=s.payment_version and c.member_id=s.member_id
        where s.payment_id=item and s.payment_version=gen and s.kind='APPLY' and s.cents<>c.cents-c.pending_cents-case when s.member_id=entry.member_a then funded_a else funded_b end) then
        raise exception 'Crédito deve corresponder à contribuição menos responsabilidade' using errcode='23514';end if;
    end loop;
    for gen in select distinct s.payment_version from private.settlement_postings s where s.payment_id=item loop
      if gen>entry.version or (exists(select 1 from private.settlement_postings s where s.payment_id=item and s.payment_version=gen and s.kind='APPLY')
        and (select count(*) from private.payment_contributions c where c.payment_id=item and c.payment_version=gen)<>2) then raise exception 'Posting exige geração válida de pagamento' using errcode='23514';end if;
      if (select count(*)<>2 or sum(s.cents)<>0 or count(distinct s.kind)<>1 or bool_or(s.member_id not in(entry.member_a,entry.member_b))
        from private.settlement_postings s where s.payment_id=item and s.payment_version=gen) then raise exception 'Postings bilaterais exigem soma zero' using errcode='23514';end if;
    end loop;
    if exists(select 1 from private.settlement_postings s left join private.settlement_postings original on original.id=s.reverses
      where s.payment_id=item and s.kind='REVERSE' and (original.kind<>'APPLY' or original.payment_id<>item or original.member_id<>s.member_id or s.cents<>-original.cents)) then
      raise exception 'Reversão deve negar o snapshot original' using errcode='23514';end if;
    if exists(select 1 from private.settlement_postings s where s.payment_id=item and s.kind='APPLY' and not exists(select 1 from private.settlement_postings reversal where reversal.reverses=s.id)
      and (entry.status<>'CONFIRMED' or s.payment_version<>entry.version)) then raise exception 'Crédito anterior precisa ser revertido' using errcode='23514';end if;
    if entry.status='CONFIRMED' and ((select count(*) from private.settlement_postings s where s.payment_id=item and s.payment_version=entry.version and s.kind='APPLY')<>2
      or (select count(*) from private.payment_contributions c where c.payment_id=item and c.payment_version=entry.version)<>2) then
      raise exception 'Confirmação exige alocações e postings completos' using errcode='23514';end if;
    if entry.status='PROVISIONAL' and exists(select 1 from private.settlement_postings s where s.payment_id=item and s.payment_version=entry.version) then
      raise exception 'Provisório não gera crédito confirmado' using errcode='23514';end if;
    for obligation in select distinct o.* from private.obligations o join private.payment_allocations a on a.obligation_id=o.id where a.payment_id=item loop
      if obligation.snapshot->'members' is distinct from jsonb_build_array(entry.member_a,entry.member_b) then raise exception 'Integrantes divergem da responsabilidade aprovada' using errcode='23514';end if;
      select coalesce(sum(a.cents),0),coalesce(sum(a.financed_a_cents),0),coalesce(sum(a.financed_b_cents),0) into allocated,funded_a,funded_b
        from private.payment_allocations a join private.payments p on p.id=a.payment_id and p.version=a.payment_version and p.status='CONFIRMED' where a.household_id=entry.household_id and a.obligation_id=obligation.id;
      if allocated>obligation.total_cents or funded_a>(obligation.snapshot->'shares'->>0)::bigint or funded_b>(obligation.snapshot->'shares'->>1)::bigint then
        raise exception 'Alocações excedem saldo da obrigação' using errcode='23514';end if;
      select coalesce(sum(a.cents),0) into allocated from private.payment_allocations a
        join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
        where a.household_id=entry.household_id and a.obligation_id=obligation.id and p.status in('CONFIRMED','PROVISIONAL');
      if allocated>obligation.total_cents then raise exception 'O conjunto ativo excede o devido' using errcode='23514';end if;
    end loop;
  end loop;
  return null;
end;
$$;

create or replace function private.provisional_allocations(p_exclude uuid default null) returns table(id uuid,financed_a bigint,financed_b bigint)
language plpgsql stable security definer set search_path='' as $$
declare selected_household uuid;
begin
  select m.household_id into selected_household from public.household_members m where m.user_id=(select auth.uid()) and m.active;
  if selected_household is null or not private.financial_member(selected_household) then return;end if;
  return query
    with confirmed as (
      select a.obligation_id,sum(a.financed_a_cents)::bigint as used_a,sum(a.financed_b_cents)::bigint as used_b
      from private.payment_allocations a join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
      where a.household_id=selected_household and p.status='CONFIRMED' and p.id is distinct from p_exclude group by a.obligation_id
    ), pending as (
      select a.id,a.cents,o.snapshot,coalesce(c.used_a,0) as used_a,coalesce(c.used_b,0) as used_b,
        (sum(a.cents) over(partition by a.obligation_id order by p.projection_order,p.id,a.card_bill_item_id,a.id rows unbounded preceding))::bigint as accumulated
      from private.payment_allocations a join private.payments p on p.household_id=a.household_id and p.id=a.payment_id and p.version=a.payment_version
      join private.obligations o on o.household_id=a.household_id and o.id=a.obligation_id
      left join confirmed c on c.obligation_id=a.obligation_id
      where a.household_id=selected_household and p.status='PROVISIONAL' and p.id is distinct from p_exclude
    ), projected as (
      select a.id,
        private.funded_responsibility(a.accumulated,(a.snapshot->'shares'->>0)::bigint,(a.snapshot->'shares'->>1)::bigint,a.used_a,a.used_b) as after_shares,
        private.funded_responsibility(a.accumulated-a.cents,(a.snapshot->'shares'->>0)::bigint,(a.snapshot->'shares'->>1)::bigint,a.used_a,a.used_b) as before_shares
      from pending a
    ) select p.id,(p.after_shares)[1]-(p.before_shares)[1],(p.after_shares)[2]-(p.before_shares)[2] from projected p;
end;
$$;
revoke all on function private.provisional_allocations(uuid) from public,anon;
grant execute on function private.provisional_allocations(uuid) to authenticated;

create or replace view public.settlement_balances_read with(security_invoker=true) as
  with projected as materialized (
    select a.household_id,a.payment_id,a.payment_version,sum(f.financed_a) as financed_a,sum(f.financed_b) as financed_b
    from private.provisional_allocations() f join private.payment_allocations a on a.id=f.id
    group by a.household_id,a.payment_id,a.payment_version
  ) select m.household_id,m.id as member_id,
    coalesce((select sum(s.cents) from private.settlement_postings s where s.household_id=m.household_id and s.member_id=m.id),0)::text as confirmed,
    coalesce((select sum(c.cents-c.pending_cents-coalesce(case when c.member_id=p.member_a then f.financed_a else f.financed_b end,0))
      from private.payment_contributions c join private.payments p on p.household_id=c.household_id and p.id=c.payment_id and p.version=c.payment_version
      left join projected f on f.household_id=p.household_id and f.payment_id=p.id and f.payment_version=p.version
      where p.household_id=m.household_id and c.member_id=m.id and p.status='PROVISIONAL'),0)::text as provisional
  from public.household_members m where m.active and private.financial_member(m.household_id);

create function private.check_card_payment_version() returns trigger language plpgsql security definer set search_path='' as $$
declare p private.payments; q jsonb:=new.snapshot;  total_pending numeric;
begin
  select * into strict p from private.payments where household_id=new.household_id and id=new.payment_id;
  if new.payment_version>p.version or (p.version=new.payment_version and (p.card_bill_id,p.transfer_link_id) is distinct from (new.card_bill_id,new.transfer_link_id)) then
    raise exception 'Contexto da geração de cartão inválido.' using errcode='23514';end if;
  if new.kind='REVERSE' then
    if not exists(select from private.card_payment_versions v where v.payment_id=p.id and v.payment_version=new.payment_version-1 and v.kind='APPLY'
      and v.card_bill_id=new.card_bill_id and v.transfer_link_id=new.transfer_link_id and v.payment_version=(q->>'reversesVersion')::integer)
      then raise exception 'O inverso deve conservar a geração de origem.' using errcode='23514';end if;
    return null;
  end if;
  if (q->>'billId',q->>'transferId',q->>'amountCents',q->>'transactionId') is distinct from (new.card_bill_id::text,new.transfer_link_id::text,p.amount_cents::text,p.transaction_id::text)
    or q->'members' is distinct from jsonb_build_array(p.member_a,p.member_b)
    or jsonb_typeof(q->'targetUses') is distinct from 'array' or jsonb_typeof(q->'pendingTargets') is distinct from 'array'
    or jsonb_typeof(q->'allocations') is distinct from 'array' then raise exception 'Snapshot de pagamento de cartão inválido.' using errcode='23514';end if;
  select sum((x->>'cents')::bigint) into total_pending from jsonb_array_elements(q->'pendingTargets') x;
  if coalesce(total_pending,0) is distinct from (select sum(c.pending_cents) from private.payment_contributions c where c.payment_id=p.id and c.payment_version=new.payment_version)
    or (select sum((x->>'cents')::bigint) from jsonb_array_elements(q->'targetUses') x) is distinct from p.amount_cents::numeric
    or exists(select from jsonb_array_elements(q->'targetUses') u group by u->'itemId' having count(*)<>1)
    or exists(select from jsonb_array_elements(q->'pendingTargets') u group by u->'itemId' having count(*)<>1)
    or exists(select from jsonb_array_elements(q->'pendingTargets') u where (u->>'cents')::bigint<=0 or coalesce(u->>'reason','') not in('UNCLASSIFIED','UNKNOWN_BRL','ADJUSTMENT','COVERAGE_GAP')
      or (u->>'itemId' is null)<>(u->>'reason'='COVERAGE_GAP') or not exists(select from jsonb_array_elements(q->'targetUses') x where x->'itemId'=u->'itemId'))
    or exists(select from jsonb_array_elements(q->'targetUses') u where (u->>'itemId' is not null and not exists(select from private.card_bill_items i
      where i.household_id=new.household_id and i.bill_id=new.card_bill_id and i.id=(u->>'itemId')::uuid)) or (u->>'cents')::bigint<=0 or (u->>'cents')::bigint<>
      coalesce((select sum(a.cents) from private.payment_allocations a where a.payment_id=p.id and a.payment_version=new.payment_version and a.card_bill_item_id=(u->>'itemId')::uuid),0)+
      coalesce((select sum((x->>'cents')::bigint) from jsonb_array_elements(q->'pendingTargets') x where x->'itemId'=u->'itemId'),0))
    or exists(select from private.payment_allocations a where a.payment_id=p.id and a.payment_version=new.payment_version and (a.basis<>'OWN_CARD_PAYMENT' or not exists(
      select from jsonb_array_elements(q->'allocations') x where (x->>'itemId',x->>'obligationId',x->>'cents',x#>>'{financed,0}',x#>>'{financed,1}')
        =(a.card_bill_item_id::text,a.obligation_id::text,a.cents::text,a.financed_a_cents::text,a.financed_b_cents::text))))
    or jsonb_array_length(q->'allocations')<>(select count(*) from private.payment_allocations a where a.payment_id=p.id and a.payment_version=new.payment_version)
    or exists(select from private.payment_contributions c where c.payment_id=p.id and c.payment_version=new.payment_version and
      (q->'contributions'->>(case when c.member_id=p.member_a then 0 else 1 end),q->'pendingContributions'->>(case when c.member_id=p.member_a then 0 else 1 end))
      is distinct from (c.cents::text,c.pending_cents::text)) then raise exception 'Aplicação, recursos e pendências não conservam o pagamento.' using errcode='23514';end if;
  return null;
end;$$;
create constraint trigger check_card_payment_version after insert on private.card_payment_versions deferrable initially deferred for each row execute function private.check_card_payment_version();
revoke all on function private.check_card_payment_version() from public,anon,authenticated,service_role;

alter function private.payment_reversal_plan(uuid,uuid,text,integer) rename to payment_reversal_plan_before_card_bills;
create function private.payment_reversal_plan(p_household uuid,p_id uuid,p_date text,p_version integer) returns jsonb language plpgsql security invoker set search_path='' as $$
declare plan jsonb;q jsonb;delta jsonb;
begin
  plan:=private.payment_reversal_plan_before_card_bills(p_household,p_id,p_date,p_version);
  select v.snapshot into q from private.card_payment_versions v where v.household_id=p_household and v.payment_id=p_id and v.payment_version=p_version and v.kind='APPLY';
  if not found then return plan;end if;
  delta:=plan->'provisionalDelta';
  if plan->>'status'='PROVISIONAL' then delta:=jsonb_build_array(((delta->>0)::bigint+(q#>>'{pendingContributions,0}')::bigint)::text,
    ((delta->>1)::bigint+(q#>>'{pendingContributions,1}')::bigint)::text);end if;
  return plan||jsonb_build_object('provisionalDelta',delta,'cardContext',jsonb_build_object('billId',q->'billId','transferId',q->'transferId'),
    'pendingTargets',q->'pendingTargets','pendingContributions',q->'pendingContributions','applicationVersion',p_version);
end;$$;
alter function public.reverse_payment(uuid,text,integer,uuid,text,jsonb) set schema private;
alter function private.reverse_payment(uuid,text,integer,uuid,text,jsonb) rename to reverse_payment_before_card_bills;
revoke all on function private.payment_reversal_plan(uuid,uuid,text,integer),private.reverse_payment_before_card_bills(uuid,text,integer,uuid,text,jsonb) from public,anon,authenticated,service_role;
create function public.reverse_payment(p_id uuid,p_date text,p_version integer,p_key uuid,p_reason text,p_preview jsonb default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;
begin
  actor:=private.duplicate_actor();
  perform 1 from public.households where id=actor.household_id for update;
  if not private.financial_member(actor.household_id) then raise exception 'Autorização alterada.' using errcode='42501';end if;
  if p_preview is null and exists(select from private.payments p where p.household_id=actor.household_id and p.id=p_id and p.card_bill_id is not null) then
    return private.sync_error('VALIDATION_ERROR','Confira a prévia da reversão da fatura.');end if;
  return private.reverse_payment_before_card_bills(p_id,p_date,p_version,p_key,p_reason,p_preview);
exception when insufficient_privilege then return private.sync_error('FORBIDDEN','Pagamento indisponível para esta sessão.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
end;$$;
revoke all on function public.reverse_payment(uuid,text,integer,uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.reverse_payment(uuid,text,integer,uuid,text,jsonb) to authenticated;

create or replace function private.plan_transfer_link(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare proposed private.transfer_links;previous private.transfer_links;selection jsonb;leg jsonb;outgoing jsonb;incoming jsonb;field text;side text;
begin
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object'
    or p_payload-array['id','kind','outgoing','incoming','fromMemberId','toMemberId']<>'{}'::jsonb
    or coalesce(p_payload->>'kind','') not in('OWN_TRANSFER','CARD_PAYMENT','COUPLE_SETTLEMENT') then raise exception 'Vínculo inválido' using errcode='22023';end if;
  foreach field in array array['id','fromMemberId','toMemberId'] loop
    if jsonb_typeof(p_payload->field) is null or jsonb_typeof(p_payload->field) not in('string','null') then raise exception 'Identificador inválido' using errcode='22023';end if;
  end loop;
  proposed.household_id:=p_household;proposed.id:=(p_payload->>'id')::uuid;proposed.kind:=p_payload->>'kind';proposed.version:=0;
  proposed.from_member_id:=(p_payload->>'fromMemberId')::uuid;proposed.to_member_id:=(p_payload->>'toMemberId')::uuid;
  if proposed.id is not null then
    select * into previous from private.transfer_links where household_id=p_household and id=proposed.id;
    if not found then raise exception 'Vínculo indisponível' using errcode='42501';end if;
    if previous.state='REVERSED' then raise exception 'Vínculo já revertido' using errcode='40001';end if;
    if (proposed.kind,proposed.from_member_id,proposed.to_member_id) is distinct from (previous.kind,previous.from_member_id,previous.to_member_id) then
      raise exception 'Reverta o vínculo antes de alterar o propósito' using errcode='22023';end if;
    proposed.version:=previous.version;
  end if;
  foreach side in array array['outgoing','incoming'] loop
    selection:=p_payload->side;
    if jsonb_typeof(selection) is null or jsonb_typeof(selection) not in('object','null') then raise exception 'Seleção inválida' using errcode='22023';end if;
    if selection<>'null'::jsonb then
      if selection-array['id','version']<>'{}'::jsonb or jsonb_typeof(selection->'id') is distinct from 'string' or jsonb_typeof(selection->'version') is distinct from 'number'
        or coalesce(selection->>'version','')!~'^[1-9][0-9]{0,9}$' then raise exception 'Seleção inválida' using errcode='22023';end if;
      leg:=private.transfer_leg(p_household,(selection->>'id')::uuid);
      if leg is null then raise exception 'Origem indisponível' using errcode='42501';end if;
      if private.effective_transaction_id(p_household,(leg->>'id')::uuid)<>(leg->>'id')::uuid then raise exception 'Alias ativo não admite novo vínculo' using errcode='22023';end if;
      if leg->>'version' is distinct from selection->>'version' then raise exception 'Origem alterada' using errcode='40001';end if;
      if leg->>'periodClosed'='true' then raise exception 'Competência fechada' using errcode='P0002';end if;
      if leg->>'cents' is null or leg->>'cents'!~'^[1-9][0-9]{0,14}$' or leg->>'hasObligation'='true' or (leg->>'hasPayment'='true' and not (
        side='outgoing' and previous.kind='CARD_PAYMENT' and previous.state='PENDING_COUNTERPART' and previous.incoming_transaction_id is null
        and previous.outgoing_transaction_id=(leg->>'id')::uuid and exists(select from private.payments pay join private.card_bills bill
          on bill.household_id=pay.household_id and bill.id=pay.card_bill_id join private.bank_transactions counterpart
          on counterpart.household_id=pay.household_id and counterpart.account_id=bill.account_id and counterpart.id=(p_payload#>>'{incoming,id}')::uuid
          where pay.household_id=p_household and pay.transfer_link_id=previous.id and pay.transaction_id=previous.outgoing_transaction_id
          and pay.amount_cents=previous.cents and pay.status<>'REVERSED'))) or leg->>'needsReview'='true'
        or leg->>'economicType' not in('UNCLASSIFIED',proposed.kind)
        or (leg->>'activeTransferId' is not null and leg->>'activeTransferId' is distinct from proposed.id::text)
        or leg->>'direction' is distinct from (case when side='outgoing' then 'OUT' else 'IN' end) then raise exception 'Origem incompatível com vínculo' using errcode='22023';end if;
      if (proposed.kind in('OWN_TRANSFER','COUPLE_SETTLEMENT') and leg->>'accountType' not in('BANK','CASH'))
        or (proposed.kind='CARD_PAYMENT' and leg->>'accountType' is distinct from (case when side='incoming' then 'CREDIT_CARD' else leg->>'accountType' end))
        or (proposed.kind='CARD_PAYMENT' and side='outgoing' and leg->>'accountType' not in('BANK','CASH')) then raise exception 'Conta incompatível com propósito' using errcode='22023';end if;
      if side='outgoing' then proposed.outgoing_transaction_id:=(leg->>'id')::uuid;outgoing:=leg;
      else proposed.incoming_transaction_id:=(leg->>'id')::uuid;incoming:=leg;end if;
    end if;
  end loop;
  if outgoing is null and incoming is null then raise exception 'Selecione ao menos uma ponta' using errcode='22023';end if;
  if outgoing is not null and incoming is not null and (outgoing->>'id'=incoming->>'id' or outgoing->>'accountId'=incoming->>'accountId' or outgoing->>'cents'<>incoming->>'cents') then
    raise exception 'Contas ou valores incompatíveis' using errcode='22023';end if;
  if (previous.outgoing_transaction_id is not null and proposed.outgoing_transaction_id is distinct from previous.outgoing_transaction_id)
    or (previous.incoming_transaction_id is not null and proposed.incoming_transaction_id is distinct from previous.incoming_transaction_id) then
    raise exception 'Reverta antes de remover ou substituir uma ponta' using errcode='22023';end if;
  if proposed.kind='COUPLE_SETTLEMENT' then
    if proposed.from_member_id is null or proposed.to_member_id is null or proposed.from_member_id=proposed.to_member_id
      or (select count(*) from public.household_members where household_id=p_household and active and id in(proposed.from_member_id,proposed.to_member_id))<>2 then
      raise exception 'Declare integrantes distintos desta família' using errcode='22023';end if;
  elsif proposed.from_member_id is not null or proposed.to_member_id is not null then raise exception 'Este propósito não atribui integrantes' using errcode='22023';end if;
  proposed.cents:=coalesce((outgoing->>'cents')::bigint,(incoming->>'cents')::bigint);
  proposed.state:=case when outgoing is not null and incoming is not null then 'LINKED' else 'PENDING_COUNTERPART' end;
  return private.transfer_preview(proposed);
end;
$$;

create function private.active_card_payment_source(p_household uuid,p_ids uuid[]) returns boolean language sql stable security invoker set search_path='' as $$
  select exists(select from private.payments p join private.card_payment_versions v on v.household_id=p.household_id and v.payment_id=p.id and v.payment_version=p.version
    join private.transfer_links l on l.household_id=p.household_id and l.id=p.transfer_link_id
    where p.household_id=p_household and p.status<>'REVERSED' and (l.outgoing_transaction_id=any(p_ids) or l.incoming_transaction_id=any(p_ids)
      or exists(select from jsonb_array_elements_text(v.snapshot#>'{evidence,proofIds}') e where e::uuid=any(p_ids))
      or exists(select from jsonb_array_elements(v.snapshot->'targetUses') u join private.card_bill_items i on i.household_id=p.household_id and i.id=(u->>'itemId')::uuid
        where i.transaction_id=any(p_ids))));$$;
alter function private.duplicate_block(uuid,uuid,uuid,boolean) rename to duplicate_block_before_card_settlement;
create function private.duplicate_block(p_household uuid,p_canonical uuid,p_shadow uuid,p_reversal boolean default false) returns jsonb language plpgsql stable security invoker set search_path='' as $$
begin
  if private.active_card_payment_source(p_household,array(select id from private.identity_group(p_household,p_canonical) union select id from private.identity_group(p_household,p_shadow)))
    then return jsonb_build_object('code','VALIDATION_ERROR','reason','Reverta primeiro a quitação vinculada à evidência financeira.');end if;
  return private.duplicate_block_before_card_settlement(p_household,p_canonical,p_shadow,p_reversal);
end;$$;
alter function private.file_undo_preview(uuid,uuid) rename to file_undo_preview_before_card_settlement;
create function private.file_undo_preview(p_household uuid,p_batch uuid) returns jsonb language plpgsql security invoker set search_path='' as $$
declare q jsonb;
begin
  q:=private.file_undo_preview_before_card_settlement(p_household,p_batch);
  if q#>>'{blocked,code}' is distinct from 'PERIOD_CLOSED' and private.active_card_payment_source(p_household,array(select id from private.bank_transactions
    where household_id=p_household and import_batch_id=p_batch and import_undone_at is null)) then
    return jsonb_set(q,'{blocked}',jsonb_build_object('code','VALIDATION_ERROR','reason','Reverta primeiro a quitação vinculada a este arquivo.'));end if;
  return q;
end;$$;
alter function private.rule_undo_preview(uuid,uuid) rename to rule_undo_preview_before_card_settlement;
create function private.rule_undo_preview(p_household uuid,p_id uuid) returns jsonb language plpgsql security invoker set search_path='' as $$
begin
  if exists(select from private.classification_rule_applications a where a.household_id=p_household and a.id=p_id and a.state='APPLIED'
      and private.active_card_payment_source(p_household,array[a.transaction_id])) then raise exception 'Reverta primeiro a quitação que utiliza esta classificação.' using errcode='22023';end if;
  return private.rule_undo_preview_before_card_settlement(p_household,p_id);
end;$$;
create function private.card_payment_item_used(p_household uuid,p_bill uuid,p_items uuid[]) returns boolean language sql stable security invoker set search_path='' as $$
  select exists(select from private.payments p join private.card_payment_versions v on v.payment_id=p.id and v.payment_version=p.version
    cross join lateral jsonb_array_elements(v.snapshot->'targetUses') u where p.household_id=p_household and p.card_bill_id=p_bill and p.status<>'REVERSED'
    and (u->>'itemId')::uuid=any(p_items));$$;
alter function private.plan_card_bill(uuid,jsonb) rename to plan_card_bill_before_settlement;
create function private.plan_card_bill(p_household uuid,p_payload jsonb) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare q jsonb;
begin
  q:=private.plan_card_bill_before_settlement(p_household,p_payload);
  if q->'removals'<>'[]' and private.card_payment_item_used(p_household,(q->>'id')::uuid,array(select (u->>'id')::uuid from jsonb_array_elements(q->'removals') u))
    then raise exception 'Reverta o pagamento que utiliza o item antes de removê-lo.' using errcode='22023';end if;
  return q;
end;$$;
create function private.guard_card_payment_item() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if private.card_payment_item_used(old.household_id,old.bill_id,array[old.id]) then raise exception 'Item financiado ou reservado.' using errcode='23514';end if;
  return new;
end;$$;
create trigger guard_card_payment_item before update of removed_at on private.card_bill_items for each row when(new.removed_at is not null)
  execute function private.guard_card_payment_item();
revoke all on function private.active_card_payment_source(uuid,uuid[]),private.duplicate_block(uuid,uuid,uuid,boolean),private.file_undo_preview(uuid,uuid),
  private.rule_undo_preview(uuid,uuid),private.card_payment_item_used(uuid,uuid,uuid[]),private.plan_card_bill(uuid,jsonb),private.guard_card_payment_item()
  from public,anon,authenticated,service_role;
