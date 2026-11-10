alter table private.bank_transactions
  add column review_state text not null default 'UNREVIEWED' check(review_state in('UNREVIEWED','CONFIRMED')),
  add column reviewed_by uuid,
  add column reviewed_at timestamptz,
  add constraint transaction_reviewer foreign key(household_id,reviewed_by) references public.household_members(household_id,id),
  add constraint transaction_review_confirmation check((review_state='CONFIRMED' and reviewed_by is not null and reviewed_at is not null)
    or (review_state='UNREVIEWED' and reviewed_by is null and reviewed_at is null));
alter table private.obligation_components add column category_id uuid,
  add constraint component_category foreign key(household_id,category_id) references private.categories(household_id,id);
create index transactions_review on private.bank_transactions(household_id,period,review_state,civil_date,id);

create view public.review_transactions_read with(security_invoker=true) as
  select t.id,t.household_id,t.account_id,t.source,t.source_date_raw,t.date_semantic,t.civil_date,t.period,t.original_description as description,
    t.cents::text as cents,t.direction,t.currency,t.economic_type,t.status,t.category_id,t.payer_id,t.operational_member_id,t.reported_by,t.confirmed_by,t.confirmed_at,
    t.version,t.created_at,t.updated_at,t.import_undone_at,t.original_cents::text as original_cents,t.original_currency,
    to_char(t.source_instant at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as source_instant,
    t.review_state,t.reviewed_by,t.reviewed_at,a.name as account_name,a.type as account_type,a.ownership,a.owner_id,
    exists(select 1 from private.external_transaction_refs r where r.household_id=t.household_id and r.transaction_id=t.id and r.pending_revision is not null) as needs_review,
    links.total>0 as has_obligation,case when links.total=1 then links.id end as obligation_id,
    case when links.total=1 then links.version end as obligation_version,
    coalesce(responsibility.value,'UNASSIGNED') as responsibility
  from private.bank_transactions t join private.accounts a on a.id=t.account_id
  left join lateral(select count(*) as total,min(l.obligation_id::text)::uuid as id,min(o.version) as version
    from private.transaction_obligation_links l join private.obligations o on o.id=l.obligation_id where l.transaction_id=t.id) links on true
  left join lateral(select case when count(distinct mode)>1 then 'MIXED' else min(mode) end as value from(
    select case when c.snapshot->'snapshot'->'weights'->>1='0' then 'PERSONAL_A'
      when c.snapshot->'snapshot'->'weights'->>0='0' then 'PERSONAL_B' else 'SHARED' end as mode
      from private.transaction_obligation_links l join private.obligation_components c on c.household_id=t.household_id and c.obligation_id=l.obligation_id
      where l.transaction_id=t.id and c.kind<>'DISCOUNT') policies) responsibility on true;
revoke all on public.review_transactions_read from public,anon,authenticated;
grant select on public.review_transactions_read to authenticated;

create function private.plan_transaction_classification(p_household uuid,p_payload jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare item jsonb;movement private.bank_transactions;account private.accounts;obligation private.obligations;approved jsonb;comp jsonb;components jsonb;
  records jsonb:='[]';category uuid;operator_id uuid;component_category uuid;link_count integer;linked_id uuid;linked_version integer;purchase jsonb;
begin
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(p_payload->'records') is distinct from 'array'
    or coalesce(p_payload->>'economicType','') not in('INCOME','EXPENSE','OWN_TRANSFER','CARD_PAYMENT','COUPLE_SETTLEMENT','LOAN_RECEIPT','LOAN_REPAYMENT','REFUND','FEE')
    or jsonb_typeof(p_payload->'categoryId') is null or jsonb_typeof(p_payload->'categoryId') not in('string','null')
    or jsonb_typeof(p_payload->'operatorId') is null or jsonb_typeof(p_payload->'operatorId') not in('string','null') then
    raise exception 'Classificação inválida' using errcode='22023';end if;
  if jsonb_array_length(p_payload->'records') not between 1 and 50 or
    (select count(distinct value->>'id') from jsonb_array_elements(p_payload->'records'))<>jsonb_array_length(p_payload->'records') then
    raise exception 'Selecione de um a cinquenta movimentos distintos' using errcode='22023';end if;
  category:=(p_payload->>'categoryId')::uuid;operator_id:=(p_payload->>'operatorId')::uuid;
  if category is not null then
    if not exists(select 1 from private.categories where household_id=p_household and id=category) then raise exception 'Categoria indisponível' using errcode='42501';end if;
    if exists(select 1 from private.categories where id=category and archived) then raise exception 'Categoria arquivada' using errcode='22023';end if;
  end if;
  if operator_id is not null and not exists(select 1 from public.household_members where household_id=p_household and id=operator_id and active) then
    raise exception 'Responsável indisponível' using errcode='42501';end if;
  for item in select value from jsonb_array_elements(p_payload->'records') loop
    if jsonb_typeof(item) is distinct from 'object' or jsonb_typeof(item->'id') is distinct from 'string'
      or jsonb_typeof(item->'version') is distinct from 'number' or coalesce(item->>'version','')!~'^[1-9][0-9]{0,9}$'
      or jsonb_typeof(item->'purchase') is null or jsonb_typeof(item->'purchase') not in('object','null')
      or jsonb_typeof(item->'obligationId') is null or jsonb_typeof(item->'obligationId') not in('string','null')
      or jsonb_typeof(item->'obligationVersion') is null or jsonb_typeof(item->'obligationVersion') not in('number','null') then
      raise exception 'Seleção inválida' using errcode='22023';end if;
    select * into movement from private.bank_transactions where household_id=p_household and id=(item->>'id')::uuid;
    if not found or movement.import_undone_at is not null then raise exception 'Movimento indisponível' using errcode='42501';end if;
    if movement.version<>(item->>'version')::integer then raise exception 'Movimento alterado' using errcode='40001';end if;
    if movement.cents is null or movement.cents<=0 then raise exception 'Valor BRL precisa de confirmação' using errcode='22023';end if;
    if exists(select 1 from public.period_closures where household_id=p_household and period=movement.period and reopened_at is null) then
      raise exception 'Competência de caixa fechada' using errcode='P0002';end if;
    select * into account from private.accounts where id=movement.account_id;
    if (account.type='CREDIT_CARD' and p_payload->>'economicType' in('INCOME','LOAN_RECEIPT','LOAN_REPAYMENT','COUPLE_SETTLEMENT'))
      or (p_payload->>'economicType' in('INCOME','LOAN_RECEIPT','REFUND') and movement.direction<>'IN')
      or (p_payload->>'economicType' in('EXPENSE','FEE','LOAN_REPAYMENT') and movement.direction<>'OUT')
      or (p_payload->>'economicType'='CARD_PAYMENT' and movement.direction<>case when account.type='CREDIT_CARD' then 'IN' else 'OUT' end) then
      raise exception 'Tipo econômico incompatível com conta e direção' using errcode='22023';end if;
    approved:=null;linked_id:=null;linked_version:=null;
    select count(*) into link_count from private.transaction_obligation_links where transaction_id=movement.id;
    if link_count>0 then
      if item->>'purchase' is not null or item->>'obligationId' is not null or item->>'obligationVersion' is not null
        or p_payload->>'economicType' not in('EXPENSE','FEE')
        or (movement.economic_type<>'UNCLASSIFIED' and movement.economic_type is distinct from p_payload->>'economicType')
        or (movement.category_id is not null and movement.category_id is distinct from category) then
        raise exception 'Preserve a base financeira aprovada' using errcode='22023';end if;
      if exists(select 1 from private.transaction_obligation_links l join private.obligations o on o.id=l.obligation_id
        join public.period_closures c on c.household_id=o.household_id and c.period=o.period and c.reopened_at is null where l.transaction_id=movement.id) then
        raise exception 'Competência vinculada fechada' using errcode='P0002';end if;
      if link_count=1 then
        select o.* into obligation from private.transaction_obligation_links l join private.obligations o on o.id=l.obligation_id where l.transaction_id=movement.id;
        approved:=obligation.snapshot;linked_id:=obligation.id;linked_version:=obligation.version;
      end if;
    elsif p_payload->>'economicType' in('EXPENSE','FEE') then
      if exists(select 1 from private.payments where transaction_id=movement.id and status<>'REVERSED') then
        raise exception 'Pagamento existente deve ser preservado' using errcode='22023';end if;
      if item->>'obligationId' is not null then
        if item->>'purchase' is not null or jsonb_typeof(item->'obligationVersion') is distinct from 'number'
          or coalesce(item->>'obligationVersion','')!~'^[1-9][0-9]{0,9}$' then raise exception 'Vínculo inválido' using errcode='22023';end if;
        select * into obligation from private.obligations where household_id=p_household and id=(item->>'obligationId')::uuid;
        if not found then raise exception 'Obrigação indisponível' using errcode='42501';end if;
        if obligation.version<>(item->>'obligationVersion')::integer then raise exception 'Obrigação alterada' using errcode='40001';end if;
        if exists(select 1 from public.period_closures where household_id=p_household and period=obligation.period and reopened_at is null) then
          raise exception 'Competência vinculada fechada' using errcode='P0002';end if;
        if movement.cents>obligation.total_cents then raise exception 'Vínculo excede obrigação' using errcode='22023';end if;
        approved:=obligation.snapshot;linked_id:=obligation.id;linked_version:=obligation.version;
      else
        if item->>'purchase' is null or item->>'obligationVersion' is not null then raise exception 'Informe componentes ou obrigação existente' using errcode='22023';end if;
        purchase:=item->'purchase';approved:=private.approve_purchase(p_household,purchase);
        if (approved->>'total')::bigint<>movement.cents then raise exception 'Componentes devem somar movimento' using errcode='22023';end if;
        if exists(select 1 from public.period_closures where household_id=p_household and period=(approved->>'period')::date and reopened_at is null) then
          raise exception 'Competência de consumo fechada' using errcode='P0002';end if;
        components:='[]';
        for comp in select value from jsonb_array_elements(purchase->'components') with ordinality c(value,position) order by position loop
          if comp ? 'categoryId' and jsonb_typeof(comp->'categoryId') not in('string','null') then raise exception 'Categoria inválida' using errcode='22023';end if;
          component_category:=coalesce((comp->>'categoryId')::uuid,category);
          if component_category is not null then
            if not exists(select 1 from private.categories where household_id=p_household and id=component_category) then raise exception 'Categoria indisponível' using errcode='42501';end if;
            if exists(select 1 from private.categories where id=component_category and archived) then raise exception 'Categoria arquivada' using errcode='22023';end if;
          end if;
          components:=components||jsonb_build_array((approved->'components'->jsonb_array_length(components))||jsonb_build_object('categoryId',component_category));
        end loop;
        approved:=jsonb_set(approved,'{components}',components);
      end if;
    elsif item->>'purchase' is not null or item->>'obligationId' is not null or item->>'obligationVersion' is not null then
      raise exception 'Movimento não representa novo consumo' using errcode='22023';
    end if;
    records:=records||jsonb_build_array(jsonb_build_object('id',movement.id,'version',movement.version,'description',movement.original_description,'cents',movement.cents::text,
      'direction',movement.direction,'source',movement.source,'status',movement.status,
      'before',jsonb_build_object('economicType',movement.economic_type,'categoryId',movement.category_id,'operatorId',movement.operational_member_id,'reviewState',movement.review_state),
      'after',jsonb_build_object('economicType',p_payload->>'economicType','categoryId',category,'operatorId',operator_id,'reviewState','CONFIRMED'),
      'purchase',approved,'obligationId',linked_id,'obligationVersion',linked_version));
  end loop;
  return jsonb_build_object('records',records,'count',jsonb_array_length(records));
end;
$$;
revoke all on function private.plan_transaction_classification(uuid,jsonb) from public,anon,authenticated,service_role;

create function public.preview_transaction_classification(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;correlation uuid:=gen_random_uuid();failure text;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise a segurança da sessão.','correlationId',correlation);end if;
  return jsonb_build_object('ok',true,'data',private.plan_transaction_classification(actor.household_id,p_payload),'version',1,'correlationId',correlation);
exception
  when insufficient_privilege or foreign_key_violation then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Movimento ou atribuição indisponível nesta família.','correlationId',correlation);
  when serialization_failure then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','Os dados mudaram. Atualize a prévia sem perder sua edição.','correlationId',correlation);
  when no_data_found then return jsonb_build_object('ok',false,'code','PERIOD_CLOSED','message','Competência fechada. Preserve a base e registre um ajuste em período aberto.','correlationId',correlation);
  when data_exception or check_violation or not_null_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise os componentes, vínculos, categoria e responsabilidade.','correlationId',correlation);
end;
$$;
revoke all on function public.preview_transaction_classification(jsonb) from public,anon;
grant execute on function public.preview_transaction_classification(jsonb) to authenticated;

create function public.classify_transactions(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members;saved private.operation_keys;correlation uuid:=gen_random_uuid();failure text;fingerprint text;approved jsonb;item jsonb;
  purchase jsonb;comp jsonb;result jsonb;commitment_id uuid;obligation_id uuid;component_id uuid;position integer;i integer;
begin
  select * into actor from public.household_members where user_id=(select auth.uid()) and active;
  if not found or not private.is_member(actor.household_id,false) then failure:='FORBIDDEN';
  elsif (select auth.jwt()->>'aal') is distinct from 'aal2' then failure:='MFA_REQUIRED';
  elsif not private.financial_member(actor.household_id) then failure:='FORBIDDEN';
  elsif p_key is null or p_reason is null or length(btrim(p_reason)) not between 3 and 500 or jsonb_typeof(p_preview) is distinct from 'object' then failure:='VALIDATION_ERROR';
  elsif p_version is distinct from 0 then failure:='VERSION_CONFLICT';end if;
  if failure is not null then return jsonb_build_object('ok',false,'code',failure,'message','Revise os dados e a segurança da sessão.','correlationId',correlation);end if;
  perform 1 from public.households where id=actor.household_id for update;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,p_reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys where household_id=actor.household_id and actor_id=actor.id and operation='classify_transactions' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return jsonb_build_object('ok',false,'code','IDEMPOTENCY_CONFLICT','message','A chave já foi usada com outros dados.','correlationId',correlation);
  end if;
  approved:=private.plan_transaction_classification(actor.household_id,p_payload);
  if approved is distinct from p_preview then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','A prévia mudou. Revise novamente antes de confirmar.','correlationId',correlation);end if;
  for item in select value from jsonb_array_elements(approved->'records') loop
    purchase:=item->'purchase';obligation_id:=(item->>'obligationId')::uuid;
    if item->'after'->>'economicType' in('EXPENSE','FEE') and not exists(select 1 from private.transaction_obligation_links where transaction_id=(item->>'id')::uuid) then
      if obligation_id is null then
        commitment_id:=gen_random_uuid();obligation_id:=gen_random_uuid();position:=0;
        insert into private.commitments(id,household_id,description) values(commitment_id,actor.household_id,purchase->>'description');
        insert into private.obligations(id,household_id,commitment_id,sequence,period,due_date,total_cents,snapshot)
          values(obligation_id,actor.household_id,commitment_id,1,(purchase->>'period')::date,(purchase->>'dueDate')::date,(purchase->>'total')::bigint,purchase);
        for comp in select value from jsonb_array_elements(purchase->'components') loop
          component_id:=gen_random_uuid();position:=position+1;
          insert into private.obligation_components(id,household_id,obligation_id,position,description,kind,cents,snapshot,category_id)
            values(component_id,actor.household_id,obligation_id,position,comp->>'description',comp->>'kind',(comp->>'signedCents')::bigint,comp,(comp->>'categoryId')::uuid);
          for i in 0..1 loop
            insert into private.component_shares(household_id,component_id,member_id,weight,cents,snapshot)
              values(actor.household_id,component_id,(purchase->'members'->>i)::uuid,(comp->'snapshot'->'weights'->>i)::bigint,(comp->'shares'->>i)::bigint,comp->'snapshot');
          end loop;
        end loop;
      end if;
      insert into private.transaction_obligation_links(household_id,transaction_id,obligation_id,cents)
        values(actor.household_id,(item->>'id')::uuid,obligation_id,(item->>'cents')::bigint);
    end if;
    update private.bank_transactions set economic_type=item->'after'->>'economicType',category_id=(item->'after'->>'categoryId')::uuid,
      operational_member_id=(item->'after'->>'operatorId')::uuid,review_state='CONFIRMED',reviewed_by=actor.id,reviewed_at=now(),version=version+1,updated_at=now()
      where household_id=actor.household_id and id=(item->>'id')::uuid;
    insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
      values(actor.household_id,actor.id,'transaction.classify',(item->>'id')::uuid,
        jsonb_build_object('before',item->'before','after',(item->'after')||jsonb_build_object('obligationId',obligation_id,'purchase',purchase)),btrim(p_reason),correlation);
  end loop;
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('count',approved->'count','ids',(select jsonb_agg(value->'id') from jsonb_array_elements(approved->'records'))),'version',1,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values(actor.household_id,actor.id,'classify_transactions',p_key,fingerprint,result);
  return result;
exception
  when insufficient_privilege or foreign_key_violation then return jsonb_build_object('ok',false,'code','FORBIDDEN','message','Movimento ou atribuição indisponível nesta família.','correlationId',correlation);
  when serialization_failure then return jsonb_build_object('ok',false,'code','VERSION_CONFLICT','message','Os dados mudaram. Atualize a prévia sem perder sua edição.','correlationId',correlation);
  when no_data_found then return jsonb_build_object('ok',false,'code','PERIOD_CLOSED','message','Competência fechada. Preserve a base e registre um ajuste em período aberto.','correlationId',correlation);
  when data_exception or check_violation or not_null_violation then return jsonb_build_object('ok',false,'code','VALIDATION_ERROR','message','Revise os componentes, vínculos, categoria e responsabilidade.','correlationId',correlation);
end;
$$;
revoke all on function public.classify_transactions(jsonb,jsonb,integer,uuid,text) from public,anon;
grant execute on function public.classify_transactions(jsonb,jsonb,integer,uuid,text) to authenticated;
