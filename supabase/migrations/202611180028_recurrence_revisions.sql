create function private.recurrence_revision_state(p_due date,p_cents bigint,p_approval jsonb) returns jsonb
language sql immutable security invoker set search_path='' as $$
  select jsonb_build_object('dueDate',p_due,'cents',p_cents::text,
    'shares',p_approval->'shares','basisFingerprint',encode(extensions.digest(p_approval::text,'sha256'),'hex'),'responsibilityStatus',
    case when p_cents is null then 'AWAITING_CHARGE'
      when p_approval is null then 'UNAVAILABLE'
      when p_approval#>>'{incomeBasis,status}'='projection' then 'PROJECTED'
      else 'APPROVED' end);
$$;

create function private.recurrence_revision_approval(
  p_occurrence private.recurrence_occurrences,p_kind text,p_due date,p_cents bigint,p_policy jsonb
) returns jsonb language plpgsql stable security invoker set search_path='' as $$
begin
  if p_kind='DUE_DATE' then
    return jsonb_set(p_occurrence.approval,'{dueDate}',to_jsonb(p_due));
  end if;
  if p_cents is null then return null; end if;
  return private.recurrence_approval(p_occurrence.household_id,p_occurrence.recurrence_id,
    p_occurrence.period,p_due,p_cents,p_policy);
end;$$;

create function private.recurrence_revision_plan(p_household uuid,p_payload jsonb,p_today date) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  r private.recurrences;
  item private.recurrence_occurrences;
  terms private.amount_versions;
  version integer;
  target_period date;
  cutoff date:=date_trunc('month',p_today)::date;
  window_end date;
  last_period date;
  after_period date;
  next_due date;
  due date;
  selected uuid;
  mode text;
  cents bigint;
  previous_cents bigint;
  next_cents bigint;
  amounts jsonb;
  policy jsonb;
  next_approval jsonb;
  blocked text;
  applied integer:=0;
  rows jsonb:='[]';
begin
  if jsonb_typeof(p_payload) is distinct from 'object'
    or jsonb_typeof(p_payload->'id') is distinct from 'string'
    or jsonb_typeof(p_payload->'period') is distinct from 'string' or p_payload->>'period' !~ '^[0-9]{4}-[0-9]{2}-01$'
    or coalesce(p_payload->>'kind','') not in ('AMOUNT','DUE_DATE','REFRESH_SHARES')
  then raise exception 'Selecione a revisão e a competência.' using errcode='22023'; end if;
  selected:=(p_payload->>'id')::uuid;
  target_period:=(p_payload->>'period')::date;
  mode:=p_payload->>'kind';
  select rec.* into r from private.recurrences rec where rec.household_id=p_household and rec.id=selected;
  if not found then raise exception 'Recorrência indisponível.' using errcode='42501'; end if;
  select c.version into strict version from private.commitments c
    where c.id=selected and c.household_id=p_household and c.kind='RECURRENCE';

  if mode='AMOUNT' then
    if r.kind='VARIABLE' or target_period<greatest(r.first_period,cutoff)
      or (r.end_period is not null and target_period>r.end_period)
      or (r.occurrence_count is not null and target_period>r.first_period+make_interval(months=>(r.occurrence_count-1)*r.interval_months))
      or jsonb_typeof(p_payload->'cents') is distinct from 'string' or p_payload->>'cents' !~ '^[1-9][0-9]{0,14}$'
    then raise exception 'Informe o valor regular e vigência futura dentro do calendário.' using errcode='22023'; end if;
    cents:=(p_payload->>'cents')::bigint;
    select m.* into terms from private.amount_versions m
      where m.household_id=p_household and m.recurrence_id=selected and m.effective_period<=target_period
      order by m.effective_period desc,m.revision desc limit 1;
    if not found then raise exception 'Valor inicial indisponível.' using errcode='22023'; end if;
    policy:=coalesce(terms.responsibility,r.responsibility);
    amounts:=p_payload->'customAmounts';
    if policy->>'mode'='CUSTOM_AMOUNT' then
      if jsonb_typeof(amounts) is distinct from 'array'
      then raise exception 'Informe os dois valores do novo rateio.' using errcode='22023'; end if;
      if jsonb_array_length(amounts)<>2 or jsonb_typeof(amounts->0) is distinct from 'string'
        or jsonb_typeof(amounts->1) is distinct from 'string' or amounts->>0 !~ '^(0|[1-9][0-9]{0,14})$'
        or amounts->>1 !~ '^(0|[1-9][0-9]{0,14})$'
      then raise exception 'Revise os valores do novo rateio.' using errcode='22023'; end if;
      if (amounts->>0)::bigint+(amounts->>1)::bigint<>cents
      then raise exception 'O novo rateio deve somar o valor regular.' using errcode='22023'; end if;
      policy:=jsonb_build_object('mode','CUSTOM_AMOUNT','amounts',amounts);
    elsif amounts is distinct from 'null'::jsonb then
      raise exception 'A política atual não usa valores absolutos.' using errcode='22023';
    end if;
    if p_payload is distinct from jsonb_build_object('id',selected,'kind',mode,'period',target_period,'cents',cents::text,'customAmounts',amounts)
      or (cents=terms.cents and policy=coalesce(terms.responsibility,r.responsibility))
    then raise exception 'Informe uma alteração de valor ou de rateio.' using errcode='22023'; end if;
    select min(m.effective_period) into after_period from private.amount_versions m
      where m.household_id=p_household and m.recurrence_id=selected and m.effective_period>target_period;
    window_end:=least((greatest(cutoff,r.first_period)+interval '11 months')::date,date '9999-12-01');
    select rr.final_period into last_period from public.recurrences_read rr
      where rr.household_id=p_household and rr.id=selected;
  else
    if mode='DUE_DATE' then
      if jsonb_typeof(p_payload->'dueDate') is distinct from 'string' or p_payload->>'dueDate' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      then raise exception 'Informe o vencimento no formato de data civil.' using errcode='22023'; end if;
      due:=(p_payload->>'dueDate')::date;
      if p_payload is distinct from jsonb_build_object('id',selected,'kind',mode,'period',target_period,'dueDate',due)
      then raise exception 'O vencimento informado é inválido.' using errcode='22023'; end if;
    elsif p_payload is distinct from jsonb_build_object('id',selected,'kind',mode,'period',target_period)
    then raise exception 'Os dados do rateio são inválidos.' using errcode='22023'; end if;
    window_end:=target_period;
  end if;

  for item in select o.* from private.recurrence_occurrences o
    where o.household_id=p_household and o.recurrence_id=selected
      and o.period between target_period and window_end and (after_period is null or o.period<after_period)
    order by o.sequence
  loop
    previous_cents:=coalesce(item.charge_cents,item.regular_cents);
    next_cents:=case when mode='AMOUNT' then cents else previous_cents end;
    next_due:=coalesce(due,item.due_date);
    blocked:=null;
    next_approval:=null;
    if exists(select 1 from public.period_closures c
      where c.household_id=p_household and c.reopened_at is null
        and c.period in(item.period,date_trunc('month',item.due_date::timestamp)::date,date_trunc('month',next_due::timestamp)::date)) then
      blocked:='PERIOD_CLOSED';
    elsif mode<>'REFRESH_SHARES' and (item.period<cutoff or item.due_date<p_today) then
      blocked:='PAST';
    elsif not private.recurrence_occurrence_is_editable(item) then
      blocked:='LINKED';
    else
      next_approval:=private.recurrence_revision_approval(item,mode,next_due,next_cents,coalesce(policy,item.responsibility));
      if (item.obligation_id is not null or mode='REFRESH_SHARES')
        and (next_approval is null or next_approval#>>'{incomeBasis,status}'='projection')
      then blocked:='INCOME_REQUIRED'; end if;
    end if;
    if mode<>'AMOUNT' then
      if blocked='PERIOD_CLOSED' then raise exception 'A competência está fechada.' using errcode='P0002'; end if;
      if blocked is not null then raise exception 'A ocorrência não pode ser alterada nesta revisão.' using errcode='22023'; end if;
      if (mode='DUE_DATE' and next_due=item.due_date)
        or (mode='REFRESH_SHARES' and next_approval is not distinct from item.approval)
      then raise exception 'Os dados já conferem com a ocorrência.' using errcode='22023'; end if;
    end if;
    if blocked is null then applied:=applied+1; end if;
    rows:=rows||jsonb_build_array(jsonb_build_object(
      'id',item.id,'sequence',item.sequence,'period',item.period,
      'originalCents',item.original_amount_cents::text,'originalDueDate',item.original_due_date,
      'current',private.recurrence_revision_state(item.due_date,previous_cents,item.approval),
      'next',case when blocked is null then private.recurrence_revision_state(next_due,next_cents,next_approval) end,
      'obligationVersion',(select o.version from private.obligations o where o.household_id=p_household and o.id=item.obligation_id),
      'occurrenceVersion',item.version,'blockedBy',blocked));
  end loop;

  if mode<>'AMOUNT' and applied=0
    or mode='AMOUNT' and applied=0 and (last_period<=window_end or after_period<=window_end)
  then raise exception 'Nenhuma ocorrência elegível para esta revisão.' using errcode='22023'; end if;
  return jsonb_build_object('payload',p_payload,'version',version,'currentRegularCents',terms.cents::text,
    'until',after_period,'occurrences',rows);
end;$$;

create function public.preview_recurrence_revision(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor public.household_members; plan jsonb;
begin
  actor:=private.duplicate_actor();
  plan:=private.recurrence_revision_plan(actor.household_id,p_payload,(now() at time zone 'America/Fortaleza')::date);
  return jsonb_build_object('ok',true,'data',plan,'version',(plan->>'version')::integer,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Recorrência indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
  when no_data_found then return private.sync_error('PERIOD_CLOSED','A competência está fechada.');
  when data_exception then return private.sync_error('VALIDATION_ERROR',case when sqlstate='22023' then sqlerrm else 'Revise o valor, a vigência e o rateio.' end);
end;$$;

create function public.save_recurrence_revision(p_payload jsonb,p_preview jsonb,p_version integer,p_key uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members;
  saved private.operation_keys;
  r private.recurrences;
  item private.recurrence_occurrences;
  fingerprint text;
  correlation uuid:=gen_random_uuid();
  result jsonb;
  plan jsonb;
  choice jsonb;
  next_due date;
  target_period date;
  mode text;
  cents bigint;
  next_approval jsonb;
  policy jsonb;
  selected uuid;
  next_version integer;
begin
  actor:=private.duplicate_actor();
  if p_version not between 1 and 2147483646 or p_version is null or p_key is null
    or p_reason is null or length(btrim(p_reason)) not between 3 and 500 or jsonb_typeof(p_preview) is distinct from 'object'
    or jsonb_typeof(p_payload) is distinct from 'object'
  then raise exception 'Revise os dados e informe a justificativa.' using errcode='22023'; end if;
  perform 1 from public.households h where h.id=actor.household_id for update;
  if not private.financial_member(actor.household_id)
  then raise exception 'A autorização mudou.' using errcode='42501'; end if;
  fingerprint:=encode(extensions.digest(jsonb_build_array(p_payload,p_preview,p_version,btrim(p_reason))::text,'sha256'),'hex');
  select * into saved from private.operation_keys
    where household_id=actor.household_id and actor_id=actor.id and operation='save_recurrence_revision' and key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result; end if;
    return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
  end if;
  plan:=private.recurrence_revision_plan(actor.household_id,p_payload,(now() at time zone 'America/Fortaleza')::date);
  if p_version is distinct from (plan->>'version')::integer or plan is distinct from p_preview
  then return private.sync_error('VERSION_CONFLICT','A recorrência ou as ocorrências mudaram. Confira uma nova prévia.'); end if;

  selected:=(p_payload->>'id')::uuid;
  target_period:=(p_payload->>'period')::date;
  mode:=p_payload->>'kind';
  next_version:=p_version+1;
  select * into r from private.recurrences where household_id=actor.household_id and id=selected;

  if mode='AMOUNT' then
    cents:=(p_payload->>'cents')::bigint;
    select v.responsibility into policy from private.amount_versions v
      where v.household_id=r.household_id and v.recurrence_id=r.id and v.effective_period<=target_period
      order by v.effective_period desc,v.revision desc limit 1;
    policy:=coalesce(policy,r.responsibility);
    if policy->>'mode'='CUSTOM_AMOUNT' then
      policy:=jsonb_build_object('mode','CUSTOM_AMOUNT','amounts',p_payload->'customAmounts');
    end if;
    insert into private.amount_versions(household_id,recurrence_id,effective_period,revision,cents,
      responsibility,adjustment_index,actor_id,reason)
      values(r.household_id,r.id,target_period,next_version,cents,policy,r.adjustment_index,actor.id,btrim(p_reason));
  end if;

  for choice in select value from jsonb_array_elements(plan->'occurrences') a
    where a.value->>'blockedBy' is null
  loop
    select * into strict item from private.recurrence_occurrences o
      where o.household_id=r.household_id and o.id=(choice->>'id')::uuid;
    next_due:=(choice#>>'{next,dueDate}')::date;
    next_approval:=private.recurrence_revision_approval(item,mode,next_due,(choice#>>'{next,cents}')::bigint,coalesce(policy,item.responsibility));
    item.due_date:=next_due;
    update private.recurrence_occurrences o set due_date=next_due,approval=next_approval,
      regular_cents=case when mode='AMOUNT' then cents else o.regular_cents end,
      amount_effective_period=case when mode='AMOUNT' then target_period else o.amount_effective_period end,
      amount_revision=case when mode='AMOUNT' then next_version else o.amount_revision end,
      responsibility=coalesce(policy,o.responsibility),
      obligation_id=private.write_recurrence_obligation(item,next_approval),
      version=o.version+1,updated_at=now()
      where o.household_id=r.household_id and o.id=item.id;
  end loop;

  update private.commitments c set version=next_version,updated_at=now()
    where c.id=r.id and c.household_id=r.household_id;
  insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
    values(r.household_id,actor.id,'recurrence.revise',r.id,jsonb_build_object('after',plan),btrim(p_reason),correlation);
  result:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',r.id),'version',next_version,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result) values
    (r.household_id,actor.id,'save_recurrence_revision',p_key,fingerprint,result);
  return result;
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Recorrência indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
  when no_data_found then return private.sync_error('PERIOD_CLOSED','A competência está fechada.');
  when serialization_failure or unique_violation then return private.sync_error('VERSION_CONFLICT','A recorrência mudou. Confira uma nova prévia.');
  when data_exception then return private.sync_error('VALIDATION_ERROR',case when sqlstate='22023' then sqlerrm else 'Revise o valor, a vigência e o rateio.' end);
end;$$;

revoke all on function private.recurrence_revision_state(date,bigint,jsonb),
  private.recurrence_revision_approval(private.recurrence_occurrences,text,date,bigint,jsonb),
  private.recurrence_revision_plan(uuid,jsonb,date) from public,anon,authenticated,service_role;
revoke all on function public.preview_recurrence_revision(jsonb),
  public.save_recurrence_revision(jsonb,jsonb,integer,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.preview_recurrence_revision(jsonb),
  public.save_recurrence_revision(jsonb,jsonb,integer,uuid,text) to authenticated;
