begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select has_function('private','payment_candidate_score',array['date','bigint','date','bigint','boolean','boolean','boolean','boolean'],
  'US-08-01: calcular o score explícito de conciliação');
select to_regprocedure('private.payment_candidate_score(date,bigint,date,bigint,boolean,boolean,boolean,boolean)') is not null as score_ready \gset
\if :score_ready
select is(private.payment_candidate_score('2050-06-15',40000,'2050-06-15',40000,true,true,true,true),
  '{"score":100,"factors":[{"kind":"REFERENCE","points":40},{"kind":"BENEFICIARY","points":30},{"kind":"ACCOUNT","points":10},
    {"kind":"DATE_NEAR","points":10},{"kind":"AMOUNT","points":10}],"dateDistance":0,"amountDistance":"0"}'::jsonb,
  'Beneficiário confirmado substitui alias e o score máximo chega a 100');
select is(private.payment_candidate_score('2050-06-15',40000,'2050-06-17',41000,true,true,true,false),
  '{"score":80,"factors":[{"kind":"REFERENCE","points":40},{"kind":"BENEFICIARY","points":30},{"kind":"DATE_NEAR","points":10}],
    "dateDistance":2,"amountDistance":"1000"}'::jsonb,
  'Divergência de 1000 e outra conta preservam a correspondência forte por evidências independentes');
select is(private.payment_candidate_score('2050-06-15',40000,'2050-06-17',39000,true,false,true,false),
  '{"score":65,"factors":[{"kind":"REFERENCE","points":40},{"kind":"ALIAS","points":15},{"kind":"DATE_NEAR","points":10}],
    "dateDistance":2,"amountDistance":"1000"}'::jsonb,
  'Alias aprovado tem 15 pontos e a distância monetária é absoluta nos dois sentidos');
select is(private.payment_candidate_score('2050-06-15',40000,'2050-06-15',40000,false,false,false,false),
  '{"score":20,"factors":[{"kind":"DATE_NEAR","points":10},{"kind":"AMOUNT","points":10}],
    "dateDistance":0,"amountDistance":"0"}'::jsonb,
  'Valor igual e data próxima sozinhos ficam abaixo do mínimo de sugestão');
select is(private.payment_candidate_score('2050-06-15',40000,'2050-06-30',39800,false,false,true,true),
  '{"score":30,"factors":[{"kind":"ALIAS","points":15},{"kind":"ACCOUNT","points":10},{"kind":"DATE_WINDOW","points":5}],
    "dateDistance":15,"amountDistance":"200"}'::jsonb,
  'Alias aprovado, conta habitual e último dia da janela chegam ao limiar sem exigir valor igual');

select is(private.payment_candidate_score('2050-06-15',40000,c.movement_date,45000,false,false,false,false),
  jsonb_build_object('score',c.points,'factors',c.factors,'dateDistance',c.distance,'amountDistance','5000'),c.test)
from (values
  (date '2050-06-07',0,'[]'::jsonb,8,'Oito dias antes já ficam fora da janela inicial'),
  (date '2050-06-08',5,'[{"kind":"DATE_WINDOW","points":5}]'::jsonb,7,'Sete dias antes ainda valem cinco pontos'),
  (date '2050-06-11',5,'[{"kind":"DATE_WINDOW","points":5}]'::jsonb,4,'Quatro dias antes estão na janela sem proximidade'),
  (date '2050-06-12',10,'[{"kind":"DATE_NEAR","points":10}]'::jsonb,3,'Três dias antes valem somente dez pontos de proximidade'),
  (date '2050-06-18',10,'[{"kind":"DATE_NEAR","points":10}]'::jsonb,3,'Três dias depois também valem somente dez pontos'),
  (date '2050-06-19',5,'[{"kind":"DATE_WINDOW","points":5}]'::jsonb,4,'Quatro dias depois estão na janela sem proximidade'),
  (date '2050-06-30',5,'[{"kind":"DATE_WINDOW","points":5}]'::jsonb,15,'Quinze dias depois ainda valem cinco pontos'),
  (date '2050-07-01',0,'[]'::jsonb,16,'Dezesseis dias depois ficam fora da janela mesmo na troca de mês')
) c(movement_date,points,factors,distance,test);

select is(private.payment_candidate_score('2052-03-01',999999999999999,'2052-02-29',1,true,false,false,false),
  '{"score":50,"factors":[{"kind":"REFERENCE","points":40},{"kind":"DATE_NEAR","points":10}],
    "dateDistance":1,"amountDistance":"999999999999998"}'::jsonb,
  'Dia civil bissexto e diferença monetária grande mantêm precisão');
\endif

select * from finish();
rollback;
