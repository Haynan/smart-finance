create function private.backup_schema_version() returns text
language sql immutable set search_path='' as $$
  select '202611180050'::text;
$$;
revoke all on function private.backup_schema_version() from public,anon,authenticated,service_role;

alter function public.claim_sync_job(text,uuid) set schema private;
alter function private.claim_sync_job(text,uuid) rename to claim_sync_job_before_backup;
revoke all on function private.claim_sync_job_before_backup(text,uuid) from public,anon,authenticated,service_role;

create function public.claim_sync_job(p_mode text,p_job_id uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if (select auth.role()) is distinct from 'service_role' then
    raise exception 'Ingresso indisponível' using errcode='42501';
  end if;
  if coalesce(p_mode,'') not in('mock','sandbox','personal') then
    return private.sync_error('VALIDATION_ERROR','Ambiente inválido.');
  end if;
  -- O webhook continua persistindo recibos e gerações; só a tomada de trabalho aguarda a captura.
  if not pg_try_advisory_xact_lock_shared(7077312314191102) then
    return jsonb_build_object('ok',true,'data',null,'version',1,'correlationId',gen_random_uuid());
  end if;
  return private.claim_sync_job_before_backup(p_mode,p_job_id);
end;
$$;
revoke all on function public.claim_sync_job(text,uuid) from public,anon,authenticated;
grant execute on function public.claim_sync_job(text,uuid) to service_role;
