begin;
create extension if not exists pgtap with schema extensions;
select plan(37);
select is(private.funded_responsibility(80000,56000,24000,0,0),array[56000,24000]::bigint[],'CT-01: financiamento integral conserva shares aprovados');
select is(private.funded_responsibility(1,50,50,50,0),array[0,1]::bigint[],'Após reversão não excede responsabilidade de A');
select is(private.funded_responsibility(1,50,50,0,50),array[1,0]::bigint[],'Após reversão não excede responsabilidade de B');
select is(private.funded_responsibility(0,0,0,0,0),array[0,0]::bigint[],'Base sem recurso próprio não inventa responsabilidade');
select is(private.funded_responsibility(1,600,300,0,0),array[1,0]::bigint[],'Parcial começa no mesmo centavo do domínio TS');
select is(private.funded_responsibility(898,600,300,1,0),array[598,300]::bigint[],'Parcial cumulativa preserva resíduo');
select is(private.funded_responsibility(1,600,300,599,300),array[1,0]::bigint[],'Último centavo completa líquido de encargo/desconto');
select is(array[sum(credits[1])::bigint,sum(credits[2])::bigint],array[43000,-43000]::bigint[],'E01: saldo confirmado bilateral 430')
  from (select private.contribution_credits(paid_a,paid_b,share_a,share_b) credits from(values
    (100000::bigint,0::bigint,70000::bigint,30000::bigint),(0,20000,10000,10000),(30000,0,0,30000),(0,10000,7000,3000)) v(paid_a,paid_b,share_a,share_b)) e;
select is(private.settlement_transfer(43000,1,43000,-43000),array[-43000,43000]::bigint[],'E01: reembolso de B zera sem renda ou consumo');
select is(private.settlement_transfer(1,0,-1,1),array[1,-1]::bigint[],'Reembolso também respeita direção oposta');
select is(private.settlement_transfer(1,1,100000000000000000000::numeric,-100000000000000000000::numeric),array[-1,1]::bigint[],'Saldo agregado não é truncado para bigint de uma linha');
select throws_ok('select private.settlement_transfer(1,1,1.5::numeric,-1.5::numeric)','22023',null,'Saldo agregado continua inteiro em centavos');
select is(private.funding_eligible_cents(stage,120000,0),0::bigint,'Aquisição/entrada sem recurso próprio não gera adiantamento')
  from(values('OWN_CARD_PURCHASE'),('THIRD_PARTY_ACQUISITION'),('LOAN_RECEIPT')) s(stage);
select is(private.funding_eligible_cents(stage,120000,0),120000::bigint,'Somente desembolso próprio correspondente é elegível')
  from(values('CASH_PURCHASE'),('OWN_CARD_PAYMENT'),('THIRD_PARTY_REPAYMENT'),('LOAN_REPAYMENT')) s(stage);
select is(private.funding_eligible_cents('LOAN_FUNDED_PURCHASE',120000,120000),0::bigint,'E06: compra integralmente financiada não antecipa outro 360');
select is(private.funding_eligible_cents('LOAN_FUNDED_PURCHASE',120000,80000),40000::bigint,'Somente fração própria de compra parcialmente financiada é elegível');
select is(private.contribution_credits(120000,0,84000,36000),array[36000,-36000]::bigint[],'E06: devolução por A produz 360 uma vez');
select throws_ok(format('select private.funded_responsibility(%s,%s,%s,%s,%s)',amount,a,b,used_a,used_b),'22023',null,'Alocação inválida recusada')
  from(values('-1','1','1','0','0'),('1','-1','1','0','0'),('1','1','1','-1','0'),('1','1','1','2','0'),('3','1','1','0','0'),('null','1','1','0','0')) v(amount,a,b,used_a,used_b);
select throws_ok(format('select private.funding_eligible_cents(%L,%s,%s)',stage,amount,debt),'22023',null,'Origem inválida recusada')
  from(values('CASH_PURCHASE','2','1'),('LOAN_FUNDED_PURCHASE','1','2'),('LOAN_FUNDED_PURCHASE','1','-1'),('invalid','1','0')) v(stage,amount,debt);
select throws_ok('select private.contribution_credits(1,0,0,0)','22023',null,'Contribuições não podem sobrar');
select throws_ok('select private.settlement_transfer(43001,1,43000,-43000)','22023',null,'Reembolso não ultrapassa saldo confirmado');
select throws_ok('select private.settlement_transfer(1,0,43000,-43000)','22023',null,'Reembolso não usa direção contrária');
select is(has_function_privilege('authenticated','private.funded_responsibility(bigint,bigint,bigint,bigint,bigint)','EXECUTE'),false,'Cálculo interno não é RPC arbitrária de usuário');
select is(has_function_privilege('anon','private.contribution_credits(bigint,bigint,bigint,bigint)','EXECUTE'),false,'Anônimo não executa funções privadas');
select * from finish();
rollback;
