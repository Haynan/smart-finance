import { expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { z } from 'zod';
import { assertLocalDatabase } from '../../scripts/local-database.mjs';
import { normalizeBill, normalizeTransaction } from '@/domain/provider-data';
import {
  cardBillSourceSchema,
  cardBillCandidateSchema,
  cardBillSchema,
  cardBillItemSchema,
  validateCardBillPreview,
  isStrongBillMatch,
} from '@/domain/card-bills';
import { account, bill } from '../fixtures/card-bills';

const quote = (value: unknown) => `'${JSON.stringify(value).replaceAll("'", "''")}'`;
const camel = (row: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()),
      value,
    ]),
  );
test('US-06-01: normalizador → ingresso autorizado → fontes/agrupamento e DTOs reais, com replay e reimportação', () => {
  assertLocalDatabase(process.env);
  expect(readFileSync('supabase/config.toml', 'utf8')).toMatch(
    /^project_id\s*=\s*"smart-finance"$/m,
  );
  expect(existsSync('supabase/.temp/project-ref')).toBe(false);
  const providerAccount = {
    id: account,
    itemId: bill,
    type: 'CREDIT',
    subtype: 'CREDIT_CARD',
    currencyCode: 'BRL',
  };
  const normalizedTransaction = normalizeTransaction(
    {
      id: 'compra-ingresso-sintetica',
      accountId: account,
      description: "Compra d'água sintética",
      amount: '80',
      currencyCode: 'BRL',
      date: '2058-03-15',
      type: 'DEBIT',
      status: 'POSTED',
      creditCardMetadata: { billId: 'incomplete', totalAmount: '80' },
    },
    providerAccount,
  );
  const normalizedBill = normalizeBill({
    id: 'incomplete',
    totalAmountCurrencyCode: 'BRL',
    financeCharges: [{ id: 'iof', type: 'IOF', amount: '0.12', currencyCode: 'BRL' }],
    payments: [
      {
        id: 'relato',
        valueType: 'FULL_PAYMENT',
        paymentDate: '2058-03-15',
        amount: '100',
        currencyCode: 'BRL',
      },
    ],
  });
  expect(normalizedBill).toMatchObject({
    dueDate: null,
    totalCents: null,
    originalTotalCents: null,
  });
  const capture = `
    select set_config('request.jwt.claims','{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","aal":"aal2","role":"authenticated"}',true);
    set local role authenticated;
    update ingress_case c set grouped=grouped||jsonb_build_object('id',bill,'addItems',jsonb_build_array(
      jsonb_build_object('kind','TRANSACTION','transactionId',t.transaction_id,'transactionVersion',t.version),
      jsonb_build_object('kind','ADJUSTMENT','description','IOF selecionado explicitamente','cents','12','importedChargeId','iof'),
      jsonb_build_object('kind','ADJUSTMENT','description','Crédito manual conferido','cents','-2','importedChargeId',null)))
      from public.card_bill_transaction_candidates_read t where t.account_id=c.account;
    create temp table wire_bill as select grouped as payload,public.preview_card_bill(grouped)->'data' as preview from ingress_case;
    alter table wire_bill add saved jsonb;
    update wire_bill set saved=public.save_card_bill(payload,preview,1,gen_random_uuid(),'Agrupar compra e encargo conferidos');
    select 'CARD_BILL_WIRE:'||jsonb_build_object(
      'payload',w.payload,'preview',w.preview,'saved',w.saved,
      'source',(select to_jsonb(s) from public.card_bill_sources_read s where imported_bill_id=c.source),
      'candidate',(select to_jsonb(t) from public.card_bill_transaction_candidates_read t where account_id=c.account),
      'bill',(select to_jsonb(b) from public.card_bills_read b where id=c.bill),
      'items',(select jsonb_agg(to_jsonb(i)) from public.card_bill_items_read i where bill_id=c.bill),
      'removePayload',r.payload,'removePreview',public.preview_card_bill(r.payload)->'data'
    )::text from ingress_case c cross join wire_bill w cross join lateral(
      select c.grouped||jsonb_build_object('addItems','[]'::jsonb,'removeItemIds',jsonb_build_array(i.id)) as payload
      from public.card_bill_items_read i where i.bill_id=c.bill and i.kind='TRANSACTION'
    )r;
    reset role;
    select is((select count(*) from private.payments),payments,'Inclusão explícita não cria pagamentos') from ingress_case;
    select is((select count(*) from private.settlement_postings),postings,'Inclusão explícita não cria postings') from ingress_case;
  `;
  const sql = readFileSync('supabase/tests/200_card_bill_ingress.test.sql', 'utf8')
    .replace(
      'begin;',
      `begin; select set_config('test.card_bill_input',${quote(normalizedBill)},true); select set_config('test.card_transaction_input',${quote(normalizedTransaction)},true);`,
    )
    .replace('select * from finish();', `${capture}\nselect * from finish();`);
  const output = execFileSync(
    'docker',
    [
      'exec',
      '-i',
      'supabase_db_smart-finance',
      'psql',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-At',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    { input: sql, encoding: 'utf8', timeout: 30000, maxBuffer: 2 * 1024 * 1024 },
  );
  expect(output).not.toMatch(/^not ok /m);
  expect(output).toMatch(/^1\.\.23$/m);
  const line = output.split(/\r?\n/).find((line) => line.startsWith('CARD_BILL_WIRE:'));
  expect(line).toBeDefined();
  const row = z.record(z.string(), z.unknown());
  const wire = z
    .object({
      payload: z.unknown(),
      preview: z.unknown(),
      removePayload: z.unknown(),
      removePreview: z.unknown(),
      saved: z.object({ ok: z.literal(true), version: z.literal(2) }),
      source: row,
      candidate: row,
      bill: row,
      items: z.array(row),
    })
    .parse(JSON.parse(line!.slice('CARD_BILL_WIRE:'.length)));
  const source = cardBillSourceSchema.parse(camel(wire.source));
  const candidate = cardBillCandidateSchema.parse(camel(wire.candidate));
  const confirmed = cardBillSchema.parse(camel(wire.bill));
  const items = wire.items.map((i) => cardBillItemSchema.parse(camel(i)));
  expect(isStrongBillMatch(source, candidate)).toBe(true);
  expect(validateCardBillPreview(wire.payload, wire.preview).warnings).toContain('SOURCE_CHANGED');
  expect(validateCardBillPreview(wire.removePayload, wire.removePreview).removals).toHaveLength(1);
  expect(confirmed).toMatchObject({
    version: 2,
    totalCents: null,
    knownItemsCents: '8010',
    itemCount: 3,
    pendingReviewCount: 1,
    coverageState: 'UNKNOWN',
    sourceChanged: false,
  });
  expect(source).toMatchObject({
    totalCents: '10000',
    dueDate: '2058-04-10',
    existingBillId: confirmed.id,
  });
  expect(items).toHaveLength(3);
  expect(items.find((i) => i.kind === 'TRANSACTION')).toMatchObject({
    cents: '8000',
    needsReview: true,
  });
});
