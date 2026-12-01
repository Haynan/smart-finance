drop policy evidence_read on storage.objects;

create table private.financial_evidence (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id),
  target_kind text not null check(target_kind in('OBLIGATION','PAYMENT','JUSTIFICATION')),
  target_id uuid not null,
  target_version integer not null check(target_version>0),
  actor_id uuid not null,
  path text generated always as (household_id::text||'/'||id::text) stored,
  file_name text not null check(length(file_name) between 1 and 255),
  mime_type text not null check(mime_type in('application/pdf','image/jpeg','image/png')),
  size_bytes integer not null check(size_bytes between 1 and 5242880),
  state text not null default 'PENDING' check(state in('PENDING','ACTIVE','DELETE_PENDING','DELETED')),
  version integer not null default 1 check(version>0),
  sha256 text check(sha256~'^[0-9a-f]{64}$'),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  upload_deadline timestamptz not null,
  confirmed_at timestamptz,
  delete_requested_at timestamptz,
  deleted_at timestamptz,
  next_cleanup_at timestamptz,
  unique(path),
  check(created_at<upload_deadline and upload_deadline<expires_at),
  check((sha256 is null)=(confirmed_at is null)),
  check(state<>'PENDING' or sha256 is null),
  check(state<>'ACTIVE' or sha256 is not null),
  check((state in('DELETE_PENDING','DELETED'))=(delete_requested_at is not null)),
  check((state='DELETED')=(deleted_at is not null)),
  foreign key(household_id,actor_id) references public.household_members(household_id,id)
);
create index financial_evidence_visible_target on private.financial_evidence(household_id,target_kind,target_id,created_at desc,id)
  where state in('ACTIVE','DELETE_PENDING');
create index financial_evidence_expiry on private.financial_evidence(expires_at,id) where state='PENDING';
create index financial_evidence_queued on private.financial_evidence(upload_deadline,id) where state='DELETE_PENDING';
alter table private.financial_evidence enable row level security;
revoke all on private.financial_evidence from public,anon,authenticated,service_role;
create trigger preserve_financial_evidence before delete on private.financial_evidence
  for each row execute function private.immutable_audit();

create table private.financial_evidence_download_keys (
  household_id uuid primary key references public.households(id),
  secret bytea not null check(octet_length(secret)=32)
);
alter table private.financial_evidence_download_keys enable row level security;
revoke all on private.financial_evidence_download_keys from public,anon,authenticated,service_role;

create function private.financial_evidence_target_version(p_household uuid,p_kind text,p_id uuid,p_historical boolean default false) returns integer
language sql stable security invoker set search_path='' as $$
  select case p_kind
    when 'OBLIGATION' then case when p_historical
      then (select o.version from private.obligations o where o.household_id=p_household and o.id=p_id)
      else (select o.version from private.active_obligations o where o.household_id=p_household and o.id=p_id) end
    when 'PAYMENT' then (select p.version from private.payments p where p.household_id=p_household and p.id=p_id
      and (p_historical or p.status<>'REVERSED'))
    when 'JUSTIFICATION' then (select d.version from public.audit_events e join private.bank_difference_versions d
      on d.household_id=e.household_id and d.id=e.entity_id and d.version::text=e.changes#>>'{after,after,explanationVersion}'
      where e.household_id=p_household and e.id=p_id and e.action='reconciliation.explain'
        and (p_historical or (exists(select from private.active_obligations o where o.household_id=d.household_id and o.id=d.obligation_id)
          and exists(select from private.payments p where p.household_id=d.household_id and p.id=d.payment_id and p.status<>'REVERSED'))))
  end;
$$;

create function private.financial_evidence_visible(p_household uuid,p_id uuid) returns private.financial_evidence
language plpgsql stable security invoker set search_path='' as $$
declare attachment private.financial_evidence;
begin
  select * into attachment from private.financial_evidence e where e.household_id=p_household and e.id=p_id;
  if not found or private.financial_evidence_target_version(p_household,attachment.target_kind,attachment.target_id,true) is null then
    raise exception 'Comprovante ou vínculo indisponível.' using errcode='42501';end if;
  return attachment;
end;$$;

create function private.financial_evidence_metadata(p_row private.financial_evidence) returns jsonb
language sql immutable security invoker set search_path='' as $$
  select jsonb_build_object('id',p_row.id,'state',p_row.state,'path',p_row.path,
    'fileName',p_row.file_name,'mimeType',p_row.mime_type,'sizeBytes',p_row.size_bytes);
$$;

create function private.financial_evidence_session() returns uuid
language plpgsql stable security invoker set search_path='' as $$
declare session_claim text:=(select auth.jwt()->>'session_id');
begin
  if session_claim is null or session_claim!~*'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'Sessão indisponível.' using errcode='42501';end if;
  return session_claim::uuid;
end;$$;

create function private.financial_evidence_signature(
  p_household uuid,p_actor uuid,p_user uuid,p_session_id uuid,p_id uuid,p_version integer,p_expiry bigint
) returns bytea
language sql stable security invoker set search_path='' as $$
  select extensions.hmac(convert_to(jsonb_build_array('financial-evidence.download',p_household,p_actor,p_user,p_session_id,p_id,p_version,p_expiry)::text,'UTF8'),
    k.secret,'sha256') from private.financial_evidence_download_keys k where k.household_id=p_household;
$$;

create function public.reserve_financial_evidence(p_payload jsonb,p_key uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members;
  attachment private.financial_evidence;
  saved private.operation_keys;
  fingerprint text;
  correlation uuid:=gen_random_uuid();
  receipt jsonb;
  target jsonb;
  kind text;
  target_id uuid;
  target_version integer;
  selected_name text;
  selected_mime text;
  selected_size integer;
  upload_allowed boolean;
  requested_at timestamptz;
begin
  actor:=private.duplicate_actor();
  if p_key is null or jsonb_typeof(p_payload) is distinct from 'object'
    or not (p_payload?&array['target','name','type','size']) or p_payload-array['target','name','type','size']<>'{}'
    or jsonb_typeof(p_payload->'target') is distinct from 'object'
    or jsonb_typeof(p_payload->'name') is distinct from 'string'
    or jsonb_typeof(p_payload->'type') is distinct from 'string'
    or jsonb_typeof(p_payload->'size') is distinct from 'number' or p_payload->>'size'!~'^[1-9][0-9]{0,6}$' then
    raise exception 'Revise os dados do comprovante.' using errcode='22023';end if;
  target:=p_payload->'target';
  if not (target?&array['kind','id']) or target-array['kind','id']<>'{}'
    or coalesce(target->>'kind','') not in('OBLIGATION','PAYMENT','JUSTIFICATION')
    or jsonb_typeof(target->'id') is distinct from 'string' then
    raise exception 'Informe o vínculo financeiro do comprovante.' using errcode='22023';end if;
  kind:=target->>'kind';
  target_id:=(target->>'id')::uuid;
  selected_name:=p_payload->>'name';
  selected_mime:=lower(p_payload->>'type');
  selected_size:=(p_payload->>'size')::integer;
  if private.rule_text_length(selected_name) not between 1 and 255 or private.rule_control_text(selected_name)
    or selected_name~U&'[\2028\2029]' or strpos(selected_name,'/')>0 or strpos(selected_name,chr(92))>0 or strpos(selected_name,':')>0
    or private.duplicate_reason(regexp_replace(selected_name,'\.[^.]*$',''))=''
    or selected_size not between 1 and 5242880
    or not (selected_mime='application/pdf' and selected_name~*'\.pdf$'
      or selected_mime='image/jpeg' and selected_name~*'\.jpe?g$' or selected_mime='image/png' and selected_name~*'\.png$') then
    raise exception 'Selecione um PDF, JPEG ou PNG válido de até 5 MiB.' using errcode='22023';end if;

  perform 1 from public.households where id=actor.household_id for update;
  actor:=private.duplicate_actor();
  target_version:=private.financial_evidence_target_version(actor.household_id,kind,target_id);
  fingerprint:=encode(extensions.digest(jsonb_build_array(kind,target_id,selected_name,selected_mime,selected_size)::text,'sha256'),'hex');
  select * into saved from private.operation_keys k where k.household_id=actor.household_id and k.actor_id=actor.id
    and k.operation='reserve_financial_evidence' and k.key=p_key;
  requested_at:=clock_timestamp();
  if found then
    if saved.payload_hash<>fingerprint then
      return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
    end if;
    correlation:=(saved.result->>'correlationId')::uuid;
    select * into strict attachment from private.financial_evidence e
      where e.household_id=actor.household_id and e.id=(saved.result#>>'{data,id}')::uuid for update;
    if target_version is null and private.financial_evidence_target_version(actor.household_id,kind,target_id,true) is null then
      raise exception 'Vínculo indisponível.' using errcode='42501';end if;
    upload_allowed:=target_version is not null and attachment.state='PENDING'
      and requested_at<attachment.created_at+interval '1 hour' and requested_at<attachment.expires_at;
    if upload_allowed then
      update private.financial_evidence e set upload_deadline=greatest(e.upload_deadline,requested_at+interval '2 hours 5 minutes')
        where e.id=attachment.id returning * into attachment;
    end if;
  else
    if target_version is null then raise exception 'Vínculo indisponível.' using errcode='42501';end if;
    upload_allowed:=true;
    insert into private.financial_evidence(household_id,target_kind,target_id,target_version,actor_id,file_name,mime_type,size_bytes,
      created_at,expires_at,upload_deadline)
    values(actor.household_id,kind,target_id,target_version,actor.id,selected_name,selected_mime,selected_size,requested_at,
      requested_at+interval '24 hours',requested_at+interval '2 hours 5 minutes') returning * into attachment;
    insert into private.financial_evidence_download_keys(household_id,secret)
      values(actor.household_id,extensions.gen_random_bytes(32)) on conflict(household_id) do nothing;
  end if;
  receipt:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',attachment.id,'version',1,'path',attachment.path,
    'mimeType',attachment.mime_type,'uploadAllowed',upload_allowed),'version',1,'correlationId',correlation);
  if saved.key is null then
    insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
      values(actor.household_id,actor.id,'reserve_financial_evidence',p_key,fingerprint,receipt);
  end if;
  return receipt;
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Comprovante ou vínculo indisponível.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
  when invalid_parameter_value then return private.sync_error('VALIDATION_ERROR',sqlerrm);
  when data_exception or check_violation then return private.sync_error('VALIDATION_ERROR','Revise os dados do comprovante.');
end;$$;

create function public.authorize_financial_evidence(p_id uuid,p_purpose text default 'CONFIRM') returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; attachment private.financial_evidence;
begin
  actor:=private.duplicate_actor();
  attachment:=private.financial_evidence_visible(actor.household_id,p_id);
  if p_purpose is distinct from 'CONFIRM' or attachment.actor_id<>actor.id or attachment.state not in('PENDING','ACTIVE') then
    raise exception 'Confirmação indisponível.' using errcode='42501';end if;
  if attachment.state='PENDING' then
    if private.financial_evidence_target_version(actor.household_id,attachment.target_kind,attachment.target_id) is null then
      raise exception 'Vínculo indisponível para nova confirmação.' using errcode='42501';end if;
    if clock_timestamp()>=attachment.expires_at then
      return private.sync_error('VERSION_CONFLICT','A reserva do comprovante expirou.');end if;
  end if;
  return jsonb_build_object('ok',true,'data',private.financial_evidence_metadata(attachment)||
    jsonb_build_object('sha256',case when attachment.state='ACTIVE' then attachment.sha256 end),
    'version',attachment.version,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Comprovante ou vínculo indisponível.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
end;$$;

create function public.finalize_financial_evidence(
  p_id uuid,p_version integer,p_sha256 text,p_actor_user_id uuid,p_session_aal text,p_key uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members;
  attachment private.financial_evidence;
  saved private.operation_keys;
  fingerprint text;
  receipt jsonb;
  correlation uuid:=gen_random_uuid();
begin
  actor:=private.connection_actor(p_actor_user_id,p_session_aal);
  if p_key is null or p_version is distinct from 1 or p_sha256 is null or p_sha256!~'^[0-9a-f]{64}$' then
    return private.sync_error('VALIDATION_ERROR','Revise a confirmação do comprovante.');end if;
  attachment:=private.financial_evidence_visible(actor.household_id,p_id);
  if attachment.actor_id<>actor.id then raise exception 'Confirmação indisponível.' using errcode='42501';end if;
  select * into strict attachment from private.financial_evidence e where e.household_id=actor.household_id and e.id=p_id for update;
  if attachment.state not in('PENDING','ACTIVE') then
    return private.sync_error('VERSION_CONFLICT','O comprovante já não pode ser confirmado.');end if;

  fingerprint:=encode(extensions.digest(jsonb_build_array(p_id,p_version,p_sha256)::text,'sha256'),'hex');
  select * into saved from private.operation_keys k where k.household_id=actor.household_id and k.actor_id=actor.id
    and k.operation='finalize_financial_evidence' and k.key=p_key;
  if found then
    if saved.payload_hash=fingerprint then return saved.result;end if;
    return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');
  end if;
  if attachment.state='ACTIVE' then
    if attachment.version<>p_version+1 or attachment.sha256<>p_sha256 then
      return private.sync_error('VERSION_CONFLICT','O comprovante confirmado diverge da reserva.');end if;
  else
    if private.financial_evidence_target_version(actor.household_id,attachment.target_kind,attachment.target_id) is null then
      raise exception 'Vínculo indisponível para nova confirmação.' using errcode='42501';end if;
    if attachment.version<>p_version or clock_timestamp()>=attachment.expires_at or not exists(
      select from storage.objects o where o.bucket_id='financial-evidence' and o.name=attachment.path
        and o.metadata->>'size'=attachment.size_bytes::text
        and coalesce(o.metadata->>'mimetype',o.metadata->>'contentType')=attachment.mime_type
        and nullif(o.metadata->>'contentEncoding','') is null
    ) then return private.sync_error('VERSION_CONFLICT','O arquivo não corresponde mais à reserva.');end if;
    update private.financial_evidence e set state='ACTIVE',version=e.version+1,sha256=p_sha256,confirmed_at=clock_timestamp()
      where e.id=attachment.id returning * into attachment;
    insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
      values(actor.household_id,actor.id,'evidence.confirm',attachment.id,
        jsonb_build_object('after',jsonb_build_object('targetKind',attachment.target_kind,'targetId',attachment.target_id,
          'targetVersion',attachment.target_version,'state',attachment.state,'version',attachment.version)),
        'Confirmar comprovante validado',correlation);
  end if;

  receipt:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',attachment.id),'version',attachment.version,'correlationId',correlation);
  insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
    values(actor.household_id,actor.id,'finalize_financial_evidence',p_key,fingerprint,receipt);
  return receipt;
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Comprovante ou vínculo indisponível.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
end;$$;


create function public.issue_financial_evidence_download(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; attachment private.financial_evidence; expires bigint; signature bytea;
begin
  actor:=private.duplicate_actor();
  attachment:=private.financial_evidence_visible(actor.household_id,p_id);
  if attachment.state<>'ACTIVE' then raise exception 'Download indisponível.' using errcode='42501';end if;
  expires:=floor(extract(epoch from clock_timestamp()))::bigint+60;
  signature:=private.financial_evidence_signature(actor.household_id,actor.id,actor.user_id,private.financial_evidence_session(),p_id,attachment.version,expires);
  if signature is null then raise exception 'Download indisponível.' using errcode='42501';end if;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('id',p_id,'token',expires::text||'.'||encode(signature,'hex')),
    'version',attachment.version,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Comprovante ou vínculo indisponível.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
end;$$;

create function public.consume_financial_evidence_download(p_id uuid,p_token text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  actor public.household_members;
  attachment private.financial_evidence;
  expires bigint;
  current_time_seconds bigint;
  received bytea;
  expected bytea;
  mismatch integer:=0;
  i integer;
begin
  actor:=private.duplicate_actor();
  attachment:=private.financial_evidence_visible(actor.household_id,p_id);
  if attachment.state<>'ACTIVE' or p_token is null or length(p_token)>77 or p_token!~'^[0-9]{10,12}\.[0-9a-f]{64}$' then
    raise exception 'Download indisponível.' using errcode='42501';end if;
  expires:=split_part(p_token,'.',1)::bigint;
  current_time_seconds:=floor(extract(epoch from clock_timestamp()))::bigint;
  if expires<=current_time_seconds or expires>current_time_seconds+60 then
    raise exception 'Download indisponível.' using errcode='42501';end if;
  received:=decode(split_part(p_token,'.',2),'hex');
  expected:=private.financial_evidence_signature(actor.household_id,actor.id,actor.user_id,private.financial_evidence_session(),p_id,attachment.version,expires);
  if expected is null then raise exception 'Download indisponível.' using errcode='42501';end if;
  -- Comparar os 32 bytes evita retorno antecipado no primeiro prefixo diferente.
  for i in 0..31 loop
    mismatch:=mismatch|(get_byte(expected,i)#get_byte(received,i));
  end loop;
  if mismatch<>0 then raise exception 'Download indisponível.' using errcode='42501';end if;
  return jsonb_build_object('ok',true,'data',private.financial_evidence_metadata(attachment),
    'version',attachment.version,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Comprovante ou vínculo indisponível.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
end;$$;

create function public.list_financial_evidence(p_target_kind text,p_target_id uuid,p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.household_members; rows jsonb; total bigint;
begin
  actor:=private.duplicate_actor();
  if p_page is null or p_page<1 then
    return private.sync_error('VALIDATION_ERROR','Informe uma página válida.');end if;
  if private.financial_evidence_target_version(actor.household_id,p_target_kind,p_target_id,true) is null then
    raise exception 'Vínculo indisponível.' using errcode='42501';end if;
  select count(*) into total from private.financial_evidence e where e.household_id=actor.household_id and e.target_kind=p_target_kind
    and e.target_id=p_target_id and e.state in('ACTIVE','DELETE_PENDING');
  select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'version',e.version,'fileName',e.file_name,'mimeType',e.mime_type,
    'sizeBytes',e.size_bytes,'state',e.state,'createdAt',e.created_at) order by e.created_at desc,e.id),'[]')
  into rows from (
    select a.* from private.financial_evidence a where a.household_id=actor.household_id and a.target_kind=p_target_kind
      and a.target_id=p_target_id and a.state in('ACTIVE','DELETE_PENDING')
    order by a.created_at desc,a.id limit 20 offset (p_page::bigint-1)*20
  ) e;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('rows',rows,'page',p_page,'pageSize',20,'total',total),
    'version',1,'correlationId',gen_random_uuid());
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Comprovante ou vínculo indisponível.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
end;$$;

create function public.request_delete_financial_evidence(p_id uuid,p_version integer,p_key uuid,p_reason text,p_confirmed boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor public.household_members;
  attachment private.financial_evidence;
  saved private.operation_keys;
  fingerprint text;
  receipt jsonb;
  correlation uuid:=gen_random_uuid();
  reason text:=private.duplicate_reason(p_reason);
begin
  actor:=private.duplicate_actor();
  if p_confirmed is distinct from true or p_key is null or p_version is null or p_version<1
    or reason is null or length(reason) not between 3 and 500 or private.rule_control_text(reason) then
    return private.sync_error('VALIDATION_ERROR','Confirme explicitamente a remoção e informe o motivo.');end if;
  perform 1 from public.households where id=actor.household_id for update;
  actor:=private.duplicate_actor();
  attachment:=private.financial_evidence_visible(actor.household_id,p_id);
  select * into strict attachment from private.financial_evidence e where e.household_id=actor.household_id and e.id=p_id for update;

  fingerprint:=encode(extensions.digest(jsonb_build_array(p_id,p_version,reason)::text,'sha256'),'hex');
  select * into saved from private.operation_keys k where k.household_id=actor.household_id and k.actor_id=actor.id
    and k.operation='request_delete_financial_evidence' and k.key=p_key;
  if found then
    if saved.payload_hash<>fingerprint then return private.sync_error('IDEMPOTENCY_CONFLICT','A chave já foi usada com outros dados.');end if;
    correlation:=(saved.result->>'correlationId')::uuid;
  else
    if attachment.state<>'ACTIVE' or attachment.version<>p_version then
      return private.sync_error('VERSION_CONFLICT','A versão ou o estado do comprovante mudou.');end if;
    update private.financial_evidence e set state='DELETE_PENDING',version=e.version+1,delete_requested_at=clock_timestamp()
      where e.id=attachment.id returning * into attachment;
    insert into public.audit_events(household_id,actor_id,action,entity_id,changes,reason,correlation_id)
      values(actor.household_id,actor.id,'evidence.delete',attachment.id,
        jsonb_build_object('after',jsonb_build_object('targetKind',attachment.target_kind,'targetId',attachment.target_id,
          'targetVersion',attachment.target_version,'state',attachment.state,'version',attachment.version)),
        reason,correlation);
  end if;
  receipt:=jsonb_build_object('ok',true,'data',jsonb_build_object('id',attachment.id,'version',attachment.version,'state',attachment.state,
    'path',case when attachment.state='DELETE_PENDING' and clock_timestamp()>=attachment.upload_deadline then attachment.path end,
    'removalReady',attachment.state='DELETE_PENDING' and clock_timestamp()>=attachment.upload_deadline),
    'version',attachment.version,'correlationId',correlation);
  if saved.key is null then
    insert into private.operation_keys(household_id,actor_id,operation,key,payload_hash,result)
      values(actor.household_id,actor.id,'request_delete_financial_evidence',p_key,fingerprint,receipt);
  end if;
  return receipt;
exception
  when insufficient_privilege then return private.sync_error('FORBIDDEN','Comprovante ou vínculo indisponível.');
  when invalid_authorization_specification then return private.sync_error('MFA_REQUIRED','Confirme a segurança da sessão.');
end;$$;

create function public.claim_financial_evidence_cleanup(p_limit integer default 20) returns jsonb
language plpgsql security definer set search_path='' as $$
declare rows jsonb; checked_at timestamptz:=clock_timestamp();
begin
  if (select auth.role()) is distinct from 'service_role' then
    return private.sync_error('FORBIDDEN','Limpeza indisponível.');end if;
  if p_limit is null or p_limit not between 1 and 100 then
    return private.sync_error('VALIDATION_ERROR','Informe o limite da limpeza.');end if;
  with candidates as materialized (
    select e.id from private.financial_evidence e
      where ((e.state='PENDING' and e.expires_at<=checked_at) or e.state='DELETE_PENDING')
        and e.upload_deadline<=checked_at and (e.next_cleanup_at is null or e.next_cleanup_at<=checked_at)
      order by e.upload_deadline,e.id limit p_limit for update skip locked
  ), claimed as (
    update private.financial_evidence e set state='DELETE_PENDING',version=e.version+case when e.state='PENDING' then 1 else 0 end,
      delete_requested_at=coalesce(e.delete_requested_at,checked_at),next_cleanup_at=checked_at+interval '10 minutes'
      from candidates c where c.id=e.id returning e.id,e.version,e.path,e.upload_deadline
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'version',c.version,'path',c.path) order by c.upload_deadline,c.id),'[]')
    into rows from claimed c;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('rows',rows),'version',1,'correlationId',gen_random_uuid());
end;$$;

create function public.finish_delete_financial_evidence(p_id uuid,p_version integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare attachment private.financial_evidence;
begin
  if (select auth.role()) is distinct from 'service_role' then
    return private.sync_error('FORBIDDEN','Limpeza indisponível.');end if;
  select * into attachment from private.financial_evidence e where e.id=p_id for update;
  if not found then return private.sync_error('FORBIDDEN','Comprovante indisponível.');end if;
  if p_version is null or p_version<1 then return private.sync_error('VALIDATION_ERROR','Informe a versão da exclusão.');end if;
  if attachment.state='DELETE_PENDING' then
    if p_version<>attachment.version or clock_timestamp()<attachment.upload_deadline
      or exists(select from storage.objects o where o.bucket_id='financial-evidence' and o.name=attachment.path) then
      return private.sync_error('VERSION_CONFLICT','A exclusão física ainda não foi concluída.');end if;
    update private.financial_evidence e set state='DELETED',version=e.version+1,deleted_at=clock_timestamp()
      where e.id=attachment.id returning * into attachment;
  elsif attachment.state<>'DELETED' or (p_version<>attachment.version and p_version<>attachment.version-1) then
    return private.sync_error('VERSION_CONFLICT','A versão ou o estado do comprovante mudou.');
  end if;
  return jsonb_build_object('ok',true,'data',jsonb_build_object('id',attachment.id),'version',attachment.version,'correlationId',gen_random_uuid());
end;$$;

revoke all on function private.financial_evidence_target_version(uuid,text,uuid,boolean),private.financial_evidence_visible(uuid,uuid),
  private.financial_evidence_metadata(private.financial_evidence),private.financial_evidence_session(),
  private.financial_evidence_signature(uuid,uuid,uuid,uuid,uuid,integer,bigint),
  public.reserve_financial_evidence(jsonb,uuid),public.authorize_financial_evidence(uuid,text),
  public.finalize_financial_evidence(uuid,integer,text,uuid,text,uuid),public.issue_financial_evidence_download(uuid),
  public.consume_financial_evidence_download(uuid,text),public.list_financial_evidence(text,uuid,integer),
  public.request_delete_financial_evidence(uuid,integer,uuid,text,boolean),public.claim_financial_evidence_cleanup(integer),
  public.finish_delete_financial_evidence(uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.reserve_financial_evidence(jsonb,uuid),public.authorize_financial_evidence(uuid,text),
  public.issue_financial_evidence_download(uuid),public.consume_financial_evidence_download(uuid,text),
  public.list_financial_evidence(text,uuid,integer),public.request_delete_financial_evidence(uuid,integer,uuid,text,boolean) to authenticated;
grant execute on function public.finalize_financial_evidence(uuid,integer,text,uuid,text,uuid),
  public.claim_financial_evidence_cleanup(integer),public.finish_delete_financial_evidence(uuid,integer) to service_role;
