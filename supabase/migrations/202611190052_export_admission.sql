create table private.financial_export_reservations (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null,
  actor_id uuid not null,
  dataset text not null,
  first_day date not null,
  until_day date not null check(until_day>first_day),
  origin text,
  requested_status text,
  after_day date,
  after_key text,
  hash_authorized boolean not null,
  expires_at timestamptz not null default (clock_timestamp()+interval '1 minute'),
  check((after_day is null)=(after_key is null)),
  foreign key(household_id,actor_id) references private.financial_export_rate_limits(household_id,actor_id)
);
create index financial_export_reservations_expiry on private.financial_export_reservations(household_id,actor_id,expires_at);
alter table private.financial_export_reservations enable row level security;
revoke all on private.financial_export_reservations from public,anon,authenticated,service_role;

create function public.reserve_financial_export(p_filters jsonb,p_cursor jsonb default null) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  actor public.household_members; dataset text; origin text; requested_status text;
  allowed_origins text[]; allowed_statuses text[]; first_day date; last_month date; until_day date;
  after_day date; after_key text; uuid_shape text:='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  key_shape text; authorize_hash boolean; admitted boolean; reservation_id uuid; next_window timestamptz;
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

  insert into private.financial_export_rate_limits as q(household_id,actor_id,window_started_at,pages,hashes)
    values(actor.household_id,actor.id,date_trunc('hour',clock_timestamp(),'UTC'),1,0)
  on conflict(household_id,actor_id) do update set
    window_started_at=greatest(q.window_started_at,excluded.window_started_at),
    pages=case when q.window_started_at<excluded.window_started_at then 1 else q.pages+1 end,
    hashes=case when q.window_started_at<excluded.window_started_at then 0 else q.hashes end
  where q.window_started_at<excluded.window_started_at or q.pages<2400;
  if found then
    authorize_hash:=after_day is null;
    if not authorize_hash then
      -- Classificar o cursor faz no máximo a mesma janela de 51 linhas da leitura.
      select count(*)<=50 into authorize_hash
        from private.financial_export_rows(actor.household_id,dataset,first_day,until_day,origin,requested_status,after_day,after_key,51);
    end if;
    admitted:=true;
    if authorize_hash then
      update private.financial_export_rate_limits q set hashes=q.hashes+1
        where q.household_id=actor.household_id and q.actor_id=actor.id and q.hashes<24;
      admitted:=found;
    end if;
    if admitted then
      delete from private.financial_export_reservations r
        where r.household_id=actor.household_id and r.actor_id=actor.id and r.expires_at<=clock_timestamp();
      insert into private.financial_export_reservations(household_id,actor_id,dataset,first_day,until_day,origin,requested_status,after_day,after_key,hash_authorized)
        values(actor.household_id,actor.id,dataset,first_day,until_day,origin,requested_status,after_day,after_key,authorize_hash)
        returning id into reservation_id;
      return jsonb_build_object('ok',true,'data',jsonb_build_object('reservationId',reservation_id),
        'version',1,'correlationId',gen_random_uuid());
    end if;
  end if;

  select q.window_started_at+interval '1 hour' into strict next_window
  from private.financial_export_rate_limits q where q.household_id=actor.household_id and q.actor_id=actor.id;
  return private.sync_error('RATE_LIMITED','Limite de exportação atingido. Tente novamente em instantes.')
    ||jsonb_build_object('retryAfterSeconds',greatest(1,ceil(extract(epoch from next_window-clock_timestamp()))::integer));
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Exportação indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
  when invalid_datetime_format or datetime_field_overflow then return private.sync_error('VALIDATION_ERROR','Informe datas civis válidas.');
end;$$;

create function public.read_reserved_financial_export(p_actor_user_id uuid,p_session_aal text,p_reservation_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare actor public.household_members; reserved private.financial_export_reservations; page_rows jsonb; next_cursor jsonb; selection jsonb;
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal);
  delete from private.financial_export_reservations r
    where r.id=p_reservation_id and r.household_id=actor.household_id and r.actor_id=actor.id and r.expires_at>clock_timestamp()
    returning r.* into reserved;
  if not found then
    return private.sync_error('VERSION_CONFLICT','Reserva indisponível. Reinicie a exportação.');
  end if;

  -- A página e seu selo compartilham um snapshot. Só a admissão anterior pode autorizar o hash.
  with numbered as (
    select r.*,row_number() over(order by r.day,r.row_key collate "C") ordinal
    from private.financial_export_rows(reserved.household_id,reserved.dataset,reserved.first_day,reserved.until_day,reserved.origin,
      reserved.requested_status,reserved.after_day,reserved.after_key,51) r
  ), page as (
    select count(*) window_count,coalesce(jsonb_agg(n.fields order by n.ordinal) filter(where n.ordinal<=50),'[]') fields,
      case when count(*)>50 then (jsonb_agg(jsonb_build_object('date',n.day,'key',n.row_key)) filter(where n.ordinal=50))->0 end cursor
    from numbered n
  )
  select p.fields,p.cursor,case when reserved.hash_authorized and (reserved.after_day is null or p.window_count<=50) then (
      -- O exportador verifica o mesmo JSON compacto UTF-8 com um LF entre linhas.
      select jsonb_build_object('total',count(*),'stamp',encode(extensions.digest(convert_to(coalesce(string_agg(
        array_to_json(r.fields)::text,chr(10) order by r.day,r.row_key collate "C"),''),'UTF8'),'sha256'),'hex'))
      from private.financial_export_rows(reserved.household_id,reserved.dataset,reserved.first_day,reserved.until_day,reserved.origin,
        reserved.requested_status,null,null,null) r
    ) end
  into page_rows,next_cursor,selection from page p;
  if selection is null and (reserved.after_day is null or next_cursor is null) then
    return private.sync_error('VERSION_CONFLICT','Os dados mudaram. Reinicie a exportação.');
  end if;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('rows',page_rows,'next',next_cursor,'source',selection),
    'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Exportação indisponível nesta família.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme o segundo fator.');
end;$$;

drop function public.read_financial_export(jsonb,jsonb);
revoke all on function public.reserve_financial_export(jsonb,jsonb),public.read_reserved_financial_export(uuid,text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.reserve_financial_export(jsonb,jsonb) to authenticated;
grant execute on function public.read_reserved_financial_export(uuid,text,uuid) to service_role;

create or replace function private.backup_schema_version() returns text
language sql immutable set search_path='' as $$
  select '202611190052'::text;
$$;
