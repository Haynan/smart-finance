create function private.financial_export_reconciliations(p_household uuid,p_first date,p_until date,p_origin text,p_status text,
  p_after_day date,p_after_key text,p_limit integer)
returns table(day date,row_key text,fields text[]) language sql stable security invoker set search_path='' as $$
  with payments as materialized (
    select p.*,a.type account_type
    from private.payments p join private.bank_transactions t on t.household_id=p.household_id and t.id=p.transaction_id
    join private.accounts a on a.household_id=t.household_id and a.id=t.account_id
    where p.household_id=p_household
  ), generations as (
    select p.id,p.version from payments p
    union
    select p.id,c.payment_version from payments p join private.payment_contributions c
      on c.household_id=p.household_id and c.payment_id=p.id and c.member_id=p.member_a
    union
    select p.id,s.payment_version from payments p join private.settlement_postings s
      on s.household_id=p.household_id and s.payment_id=p.id and s.member_id=p.member_a
    union
    select p.id,v.payment_version from payments p join private.card_payment_versions v
      on v.household_id=p.household_id and v.payment_id=p.id and v.kind='REVERSE'
  ), versions as (
    select p.id,g.version,'P:'||p.id::text||':'||lpad(g.version::text,10,'0') row_key,
      case when coalesce(card.card_bill_id,prior_card.card_bill_id,p.card_bill_id) is not null then 'CARD'
        when coalesce(bank.snapshot->>'accountType',p.account_type)='CASH' then 'CASH' else 'BANK' end origin,
      case when s.kind='REVERSE' or card.kind='REVERSE' or reversal.payment_id is not null then 'REVERSED'
        when s.kind='APPLY' or bank.payment_id is not null then 'CONFIRMED'
        when g.version=p.version then p.status else 'PROVISIONAL' end status,
      coalesce(s.posting_date,reversal.posting_date,(card.snapshot->>'postingDate')::date,
        (bank.snapshot->>'postingDate')::date,case when g.version=p.version then p.posting_date end,p.paid_on) as day,
      coalesce((bank.snapshot->>'paidOn')::date,(card.snapshot->>'paidOn')::date,(prior_card.snapshot->>'paidOn')::date,
        (reversal.snapshot->>'paidOn')::date,p.paid_on) paid_on,
      p.transaction_id,coalesce(card.card_bill_id,prior_card.card_bill_id,p.card_bill_id) card_bill_id,
      coalesce(card.transfer_link_id,prior_card.transfer_link_id,p.transfer_link_id) transfer_link_id,p.amount_cents,
      coalesce(prior.payment_version,case when card.kind='REVERSE' then (card.snapshot->>'reversesVersion')::integer end) reversed_version
    from generations g join payments p on p.id=g.id
    left join private.settlement_postings s on s.household_id=p.household_id and s.payment_id=p.id
      and s.payment_version=g.version and s.member_id=p.member_a
    left join private.settlement_postings prior on prior.household_id=s.household_id and prior.id=s.reverses
    left join private.bank_reconciliation_versions bank on bank.household_id=p.household_id and bank.payment_id=p.id and bank.payment_version=g.version
    left join private.bank_reconciliation_reversals reversal on reversal.household_id=p.household_id and reversal.payment_id=p.id and reversal.reversal_version=g.version
    left join private.card_payment_versions card on card.household_id=p.household_id and card.payment_id=p.id and card.payment_version=g.version
    left join private.card_payment_versions prior_card on prior_card.household_id=p.household_id and prior_card.payment_id=p.id
      and prior_card.payment_version=prior.payment_version
  ), events as (
    select v.*,null::bigint reimbursement_applied,null::bigint reimbursement_pending from versions v
    union all
    select r.transfer_id,r.version,'T:'||r.transfer_id::text||':'||lpad(r.version::text,10,'0'),
      case when a.type='CASH' then 'CASH' else 'BANK' end,
      case when r.version=1 then 'CONFIRMED' else 'REVERSED' end,r.posting_date,r.paid_on,
      r.source_id,null::uuid,r.transfer_id,r.amount_cents,null::integer,
      case when r.version=1 then r.applied_cents else -r.applied_cents end,
      case when r.version=1 then r.excess_cents else 0 end
    from private.couple_reimbursement_versions r
    join private.bank_transactions t on t.household_id=r.household_id and t.id=r.source_id
    join private.accounts a on a.household_id=t.household_id and a.id=t.account_id
    where r.household_id=p_household and r.posting_date>=p_first and r.posting_date<p_until
  ), page as materialized (
    select e.* from events e where e.day>=p_first and e.day<p_until and (p_origin is null or e.origin=p_origin)
      and (p_status is null or e.status=p_status)
      and (p_after_day is null or (e.day,e.row_key collate "C")>(p_after_day,p_after_key collate "C"))
    order by e.day,e.row_key collate "C" limit p_limit
  )
  select e.day,e.row_key,array[e.id::text,e.version::text,e.origin,e.status,to_char(e.day,'YYYY-MM-DD'),
    to_char(e.paid_on,'YYYY-MM-DD'),e.transaction_id::text,e.card_bill_id::text,e.transfer_link_id::text,e.amount_cents::text,
    coalesce(e.reimbursement_applied::numeric,case when e.status='REVERSED' then -applied.cents else applied.cents end)::text,
    coalesce(e.reimbursement_pending::numeric,case when e.status='REVERSED' then 0 else pending.cents end)::text]
  from page e
  cross join lateral (
    select coalesce(sum(a.cents),0) cents from private.payment_allocations a
    where a.household_id=p_household and a.payment_id=e.id
      and a.payment_version=case when e.status='REVERSED' then e.reversed_version else e.version end
      and e.reimbursement_applied is null
  ) applied
  cross join lateral (
    select coalesce(sum(c.pending_cents),0) cents from private.payment_contributions c
    where c.household_id=p_household and c.payment_id=e.id and c.payment_version=e.version
      and e.reimbursement_pending is null and e.status<>'REVERSED'
  ) pending
  order by e.day,e.row_key collate "C";
$$;

create function private.financial_export_rows(p_household uuid,p_dataset text,p_first date,p_until date,p_origin text,p_status text,
  p_after_day date,p_after_key text,p_limit integer)
returns table(day date,row_key text,fields text[]) language plpgsql stable security invoker set search_path='' as $$
begin
  case p_dataset
    when 'TRANSACTIONS' then
      return query
      select t.civil_date,t.id::text,array[t.id::text,t.version::text,to_char(t.civil_date,'YYYY-MM-DD'),
        to_char(t.period,'YYYY-MM-DD'),t.original_description,t.source,t.status,t.direction,t.economic_type,t.cents::text,
        t.currency,t.account_id::text,t.category_id::text]
      from private.bank_transactions t
      where t.household_id=p_household and t.period>=greatest(p_first,date_trunc('month',p_after_day::timestamp)::date)
        and t.period<p_until and (p_origin is null or t.source=p_origin) and (p_status is null or t.status=p_status)
        and t.import_undone_at is null
        and (p_after_day is null or (t.civil_date,t.id)>(p_after_day,p_after_key::uuid))
        and not exists(select from private.transaction_duplicate_merges m where m.household_id=t.household_id and m.shadow_id=t.id and m.state='ACTIVE')
      order by t.period,t.civil_date,t.id limit p_limit;
    when 'OBLIGATIONS' then
      return query
      select o.period,o.id::text,array[o.id::text,o.version::text,o.commitment_id::text,c.kind,classification.status,
        to_char(o.period,'YYYY-MM-DD'),to_char(o.due_date,'YYYY-MM-DD'),c.description,o.total_cents::text,
        case when classification.status<>'ACQUIRED' then balance.paid::text end,
        case when classification.status<>'ACQUIRED' then balance.open::text end]
      from private.active_obligations o join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
      cross join lateral private.card_bill_adjustment_balance(o.household_id,o.id) b
      cross join lateral (select b.paid_a::numeric+b.paid_b paid,
        greatest(b.due_a-b.paid_a,0)::numeric+greatest(b.due_b-b.paid_b,0) open) balance
      cross join lateral (select case when c.kind='THIRD_PARTY_ACQUISITION' then 'ACQUIRED'
        when balance.open=0 and balance.paid<o.total_cents then 'CLOSED_BY_ADJUSTMENT'
        when balance.open=0 then 'PAID' when balance.paid>0 then 'PARTIAL' else 'OPEN' end status) classification
      where o.household_id=p_household and o.period>=greatest(p_first,p_after_day) and o.period<p_until
        and (p_after_day is null or (o.period,o.id)>(p_after_day,p_after_key::uuid))
        and (p_origin is null or c.kind=p_origin) and (p_status is null or classification.status=p_status)
      order by o.period,o.id limit p_limit;
    when 'SHARES' then
      return query
      select o.period,k.key,array[o.id::text,o.version::text,i.id::text,i.position::text,i.kind,s.member_id::text,c.kind,
        classification.status,to_char(o.period,'YYYY-MM-DD'),to_char(o.due_date,'YYYY-MM-DD'),i.description,s.cents::text,s.weight::text]
      from private.active_obligations o join private.commitments c on c.household_id=o.household_id and c.id=o.commitment_id
      join private.obligation_components i on i.household_id=o.household_id and i.obligation_id=o.id
      join private.component_shares s on s.household_id=i.household_id and s.component_id=i.id
      cross join lateral (select o.id::text||':'||i.id::text||':'||s.member_id::text||':'||lpad(o.version::text,10,'0') key) k
      cross join lateral (select case when o.snapshot#>>'{incomeBasis,status}'='projection' then 'PROJECTED' else 'APPROVED' end status) classification
      where o.household_id=p_household and o.period>=greatest(p_first,p_after_day) and o.period<p_until
        and (p_origin is null or c.kind=p_origin)
        and (p_status is null or classification.status=p_status)
        and (p_after_day is null or (o.period,k.key collate "C")>(p_after_day,p_after_key collate "C"))
      order by o.period,k.key collate "C" limit p_limit;
    when 'DEBTS' then
      return query
      with debts as (
        select l.id,l.agreement_version,'CASH_LOAN' origin,l.agreement_status,l.description,l.creditor_name,
          l.first_due_date,l.last_due_date,l.next_due_date,l.open_cents,l.remaining_installments
        from public.cash_loans_read l where l.household_id=p_household and (p_origin is null or p_origin='CASH_LOAN')
        union all
        select l.id,l.agreement_version,'THIRD_PARTY_CARD',l.agreement_status,l.description,l.creditor_name,
          c.first_due_date,l.repayment_last_due_date,l.next_due_date,l.open_cents,l.remaining_installments
        from public.third_party_cards_read l join private.commitments c on c.household_id=l.household_id and c.id=l.id
        where l.household_id=p_household and (p_origin is null or p_origin='THIRD_PARTY_CARD')
      )
      select d.first_due_date,d.id::text,array[d.id::text,d.agreement_version::text,d.origin,classification.status,d.agreement_status,
        d.description,d.creditor_name,to_char(d.first_due_date,'YYYY-MM-DD'),to_char(d.last_due_date,'YYYY-MM-DD'),
        to_char(d.next_due_date,'YYYY-MM-DD'),d.open_cents,d.remaining_installments::text]
      from debts d
      cross join lateral (select case when d.agreement_status='OPEN' then 'OPEN' else 'CLOSED' end status) classification
      where d.first_due_date>=greatest(p_first,p_after_day) and d.first_due_date<p_until
        and (p_after_day is null or (d.first_due_date,d.id)>(p_after_day,p_after_key::uuid))
        and (p_status is null or classification.status=p_status)
      order by d.first_due_date,d.id limit p_limit;
    when 'RECONCILIATIONS' then
      return query select r.day,r.row_key,r.fields
      from private.financial_export_reconciliations(p_household,p_first,p_until,p_origin,p_status,p_after_day,p_after_key,p_limit) r;
  end case;
end;$$;

create function public.read_financial_export(p_filters jsonb,p_cursor jsonb default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  actor public.household_members; dataset text; origin text; requested_status text;
  allowed_origins text[]; allowed_statuses text[]; first_day date; last_month date; until_day date;
  after_day date; after_key text; uuid_shape text:='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  key_shape text; page_rows jsonb; last_cursor jsonb; selection jsonb; window_count integer;
begin
  actor:=private.duplicate_actor();
  if jsonb_typeof(p_filters) is distinct from 'object' or p_filters-array['dataset','from','to','origin','status']<>'{}'::jsonb
    or jsonb_typeof(p_filters->'dataset') is distinct from 'string'
    or jsonb_typeof(p_filters->'from') is distinct from 'string' or jsonb_typeof(p_filters->'to') is distinct from 'string'
    or coalesce(jsonb_typeof(p_filters->'origin'),'null') not in('string','null')
    or coalesce(jsonb_typeof(p_filters->'status'),'null') not in('string','null')
    or p_filters->>'from'!~'^[0-9]{4}-(0[1-9]|1[0-2])-01$' or p_filters->>'to'!~'^[0-9]{4}-(0[1-9]|1[0-2])-01$' then
    return private.sync_error('VALIDATION_ERROR','Informe o relatório e as competências completas.');end if;
  dataset:=p_filters->>'dataset';origin:=p_filters->>'origin';requested_status:=p_filters->>'status';
  case dataset
    when 'TRANSACTIONS' then allowed_origins:=array['MANUAL','PLUGGY','CSV','OFX'];allowed_statuses:=array['POSTED','PENDING'];
    when 'OBLIGATIONS' then
      allowed_origins:=array['ONE_OFF','RECURRENCE','CARD_PURCHASE','CASH_LOAN','THIRD_PARTY_CARD','THIRD_PARTY_ACQUISITION'];
      allowed_statuses:=array['OPEN','PARTIAL','PAID','ACQUIRED','CLOSED_BY_ADJUSTMENT'];
    when 'SHARES' then
      allowed_origins:=array['ONE_OFF','RECURRENCE','CARD_PURCHASE','CASH_LOAN','THIRD_PARTY_CARD','THIRD_PARTY_ACQUISITION'];
      allowed_statuses:=array['APPROVED','PROJECTED'];
    when 'DEBTS' then allowed_origins:=array['CASH_LOAN','THIRD_PARTY_CARD'];allowed_statuses:=array['OPEN','CLOSED'];
    when 'RECONCILIATIONS' then allowed_origins:=array['BANK','CASH','CARD'];allowed_statuses:=array['CONFIRMED','PROVISIONAL','REVERSED'];
    else return private.sync_error('VALIDATION_ERROR','Selecione um relatório disponível.');
  end case;
  if (origin is not null and not (origin=any(allowed_origins))) or
    (requested_status is not null and not (requested_status=any(allowed_statuses))) then
    return private.sync_error('VALIDATION_ERROR','Origem ou situação incompatível com o relatório.');end if;
  first_day:=(p_filters->>'from')::date;last_month:=(p_filters->>'to')::date;
  if not private.valid_closure_month(first_day) or not private.valid_closure_month(last_month) or last_month<first_day then
    return private.sync_error('VALIDATION_ERROR','Informe a competência final a partir da inicial.');end if;
  until_day:=(last_month+interval '1 month')::date;

  if p_cursor is not null and p_cursor<>'null'::jsonb then
    key_shape:=case dataset when 'SHARES' then uuid_shape||':'||uuid_shape||':'||uuid_shape||':[0-9]{10}'
      when 'RECONCILIATIONS' then '[PT]:'||uuid_shape||':[0-9]{10}' else uuid_shape end;
    if jsonb_typeof(p_cursor) is distinct from 'object' or p_cursor-array['date','key']<>'{}'::jsonb
      or jsonb_typeof(p_cursor->'date') is distinct from 'string' or jsonb_typeof(p_cursor->'key') is distinct from 'string'
      or p_cursor->>'date'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or p_cursor->>'key'!~('^'||key_shape||'$') then
      return private.sync_error('VALIDATION_ERROR','Página incompatível com os filtros da exportação.');end if;
    after_day:=(p_cursor->>'date')::date;after_key:=p_cursor->>'key';
    if after_day<first_day or after_day>=until_day or (dataset in('OBLIGATIONS','SHARES') and extract(day from after_day)<>1) then
      return private.sync_error('VALIDATION_ERROR','Página fora das competências da exportação.');end if;
  end if;

  with numbered as (
    select r.*,row_number() over(order by r.day,r.row_key collate "C") ordinal
    from private.financial_export_rows(actor.household_id,dataset,first_day,until_day,origin,requested_status,after_day,after_key,51) r
  )
  select count(*),coalesce(jsonb_agg(n.fields order by n.ordinal) filter(where n.ordinal<=50),'[]'),
    (jsonb_agg(jsonb_build_object('date',n.day,'key',n.row_key)) filter(where n.ordinal=50))->0
  into window_count,page_rows,last_cursor from numbered n;
  if window_count<=50 then last_cursor:=null;end if;

  if after_day is null or last_cursor is null then
    -- The client verifies the same UTF-8 compact JSON arrays, using a single LF between rows.
    select jsonb_build_object('total',count(*),'stamp',encode(extensions.digest(convert_to(coalesce(string_agg(
      array_to_json(r.fields)::text,chr(10) order by r.day,r.row_key collate "C"),''),'UTF8'),'sha256'),'hex'))
    into selection
    from private.financial_export_rows(actor.household_id,dataset,first_day,until_day,origin,requested_status,null,null,null) r;
  end if;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('rows',page_rows,'next',last_cursor,'source',selection),
    'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Exportação indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
  when invalid_datetime_format or datetime_field_overflow then return private.sync_error('VALIDATION_ERROR','Informe datas civis válidas.');
end;$$;

revoke all on function private.financial_export_reconciliations(uuid,date,date,text,text,date,text,integer),
  private.financial_export_rows(uuid,text,date,date,text,text,date,text,integer),public.read_financial_export(jsonb,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.read_financial_export(jsonb,jsonb) to authenticated;
