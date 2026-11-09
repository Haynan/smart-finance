create function private.funding_eligible_cents(p_stage text,p_amount bigint,p_debt_funded bigint) returns bigint
language plpgsql immutable security invoker set search_path='' as $$
begin
  if p_stage is null or p_stage not in ('CASH_PURCHASE','OWN_CARD_PURCHASE','OWN_CARD_PAYMENT','THIRD_PARTY_ACQUISITION','THIRD_PARTY_REPAYMENT','LOAN_RECEIPT','LOAN_FUNDED_PURCHASE','LOAN_REPAYMENT')
    or p_amount is null or p_debt_funded is null or p_amount<0 or p_debt_funded<0 or p_debt_funded>p_amount or (p_debt_funded<>0 and p_stage<>'LOAN_FUNDED_PURCHASE') then
    raise exception 'Origem de financiamento inválida' using errcode='22023';
  end if;
  if p_stage in ('OWN_CARD_PURCHASE','THIRD_PARTY_ACQUISITION','LOAN_RECEIPT') then return 0; end if;
  return p_amount-p_debt_funded;
end;
$$;
revoke all on function private.funding_eligible_cents(text,bigint,bigint) from public,anon,authenticated;

create function private.funded_responsibility(p_amount bigint,p_a bigint,p_b bigint,p_used_a bigint,p_used_b bigint) returns bigint[]
language plpgsql immutable security invoker set search_path='' as $$
declare target bigint[]; desired_a bigint; lower_bound bigint; upper_bound bigint; share_a bigint;
begin
  if p_amount is null or p_a is null or p_b is null or p_used_a is null or p_used_b is null
    or p_amount<0 or p_a<0 or p_b<0 or p_used_a<0 or p_used_b<0 or p_used_a>p_a or p_used_b>p_b
    or p_amount>p_a::numeric+p_b-p_used_a-p_used_b then raise exception 'Alocação excede responsabilidade aberta' using errcode='22023'; end if;
  if p_amount=0 then return array[0,0]::bigint[]; end if;
  target:=private.allocate_pair((p_used_a::numeric+p_used_b+p_amount)::bigint,p_a,p_b);
  desired_a:=target[1]-p_used_a;
  -- Reversão conserva snapshots anteriores; corrigir o resíduo dentro do saldo de cada integrante.
  lower_bound:=greatest(0,p_amount-(p_b-p_used_b));upper_bound:=least(p_amount,p_a-p_used_a);
  share_a:=greatest(lower_bound,least(upper_bound,desired_a));
  return array[share_a,p_amount-share_a];
end;
$$;
revoke all on function private.funded_responsibility(bigint,bigint,bigint,bigint,bigint) from public,anon,authenticated;

create function private.contribution_credits(p_paid_a bigint,p_paid_b bigint,p_responsibility_a bigint,p_responsibility_b bigint) returns bigint[]
language plpgsql immutable security invoker set search_path='' as $$
begin
  if p_paid_a is null or p_paid_b is null or p_responsibility_a is null or p_responsibility_b is null
    or p_paid_a<0 or p_paid_b<0 or p_responsibility_a<0 or p_responsibility_b<0
    or p_paid_a::numeric+p_paid_b<>p_responsibility_a::numeric+p_responsibility_b then raise exception 'Contribuições não conservam valor' using errcode='22023'; end if;
  return array[p_paid_a-p_responsibility_a,p_paid_b-p_responsibility_b];
end;
$$;
revoke all on function private.contribution_credits(bigint,bigint,bigint,bigint) from public,anon,authenticated;

create function private.settlement_transfer(p_amount bigint,p_payer integer,p_balance_a numeric,p_balance_b numeric) returns bigint[]
language plpgsql immutable security invoker set search_path='' as $$
begin
  if p_amount is null or p_payer is null or p_balance_a is null or p_balance_b is null or p_amount<=0 or p_payer not in (0,1)
    or p_balance_a<>trunc(p_balance_a) or p_balance_b<>trunc(p_balance_b)
    or p_balance_a+p_balance_b<>0 or p_amount>-(case when p_payer=0 then p_balance_a else p_balance_b end) then
    raise exception 'Reembolso incompatível com saldo confirmado' using errcode='22023'; end if;
  if p_payer=0 then return array[p_amount,-p_amount]; end if;
  return array[-p_amount,p_amount];
end;
$$;
revoke all on function private.settlement_transfer(bigint,integer,numeric,numeric) from public,anon,authenticated;
