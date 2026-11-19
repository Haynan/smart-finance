import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { encodeBackup, validateBackup } from '../../scripts/backup-format.mjs';

const household = '10000000-0000-4000-8000-000000000001';
const member = '10000000-0000-4000-8000-000000000002';
const attachment = '10000000-0000-4000-8000-000000000003';
const target = '10000000-0000-4000-8000-000000000004';
const other = '10000000-0000-4000-8000-000000000005';
const migration = '202611180050';
const tables = [
  'public.households',
  'public.profiles',
  'public.household_members',
  'private.bank_transactions',
  'private.financial_evidence',
];
const file = Buffer.alloc(65541, 0x72);
const sha256 = createHash('sha256').update(file).digest('hex');
const evidence = {
  id: attachment,
  household_id: household,
  target_kind: 'OBLIGATION',
  target_id: target,
  path: `${household}/${attachment}`,
  file_name: 'Recibo sintético.pdf',
  mime_type: 'application/pdf',
  size_bytes: file.length,
  state: 'ACTIVE',
  sha256,
};
const row = (table, data) => JSON.stringify({ type: 'row', table, row: data });
const largeRow = `{ "type":"row", "table":"private.bank_transactions", "row":{"id":"${target}","household_id":"${household}","cents":"9007199254740993","snapshot":{"valor":900719925474099323456789,"descrição":"Lazer 🧾"}}}`;
const rows = [
  row('public.households', { id: household }),
  row('public.profiles', { auth_user_id: member }),
  row('public.household_members', {
    household_id: household,
    id: member,
    user_id: member,
    member_order: 0,
  }),
  largeRow,
  row('private.bank_transactions', { household_id: household, id: other, cents: null }),
  row('private.financial_evidence', evidence),
];

async function* openAttachment(meta) {
  assert.deepEqual(meta, {
    id: attachment,
    path: evidence.path,
    fileName: evidence.file_name,
    mimeType: evidence.mime_type,
    sizeBytes: file.length,
    sha256,
  });
  yield file.subarray(0, 17);
  yield file.subarray(17);
}

async function encode(input = rows, open = openAttachment) {
  return Array.fromAsync(
    encodeBackup({ rows: input, openAttachment: open, household, migration, tables }),
  );
}

function lines(encoded) {
  assert(encoded.every((line) => line.endsWith('\n') && !line.endsWith('\r\n')));
  return encoded.map((line) => line.slice(0, -1));
}

function reseal(input) {
  const payload = input.slice(0, -1);
  const manifest = JSON.parse(input.at(-1));
  manifest.sha256 = createHash('sha256')
    .update(payload.join('\n') + '\n')
    .digest('hex');
  return [...payload, JSON.stringify(manifest)];
}

test('preserva a linha bruta, agrega centavos exatos e verifica bytes ativos depois do metadado', async () => {
  const encoded = await encode();
  const raw = lines(encoded);
  const stagedRows = [];
  const stagedAttachment = [];
  const manifest = await validateBackup(raw, {
    migration,
    tables,
    stageRow: (line) => stagedRows.push(line),
    stageAttachment: (record, bytes) => stagedAttachment.push([record, bytes]),
  });
  assert.deepEqual(stagedRows, rows);
  assert.equal(stagedRows[3], largeRow);
  assert.equal(manifest.type, 'manifest');
  assert.equal(manifest.schema_version, 1);
  assert.equal(manifest.household, household);
  assert.deepEqual(manifest.members, [{ id: member, slot: 0 }]);
  assert.equal(manifest.attachments, 1);
  assert.deepEqual(
    manifest.rows,
    Object.fromEntries(
      tables.map((table) => [table, table === 'private.bank_transactions' ? 2 : 1]),
    ),
  );
  assert.equal(manifest.totals['private.bank_transactions.cents'], '9007199254740993');
  assert.equal(manifest.totals['private.settlement_postings.cents'], '0');
  assert.equal(
    manifest.sha256,
    createHash('sha256').update(encoded.slice(0, -1).join('')).digest('hex'),
  );
  assert.deepEqual(
    stagedAttachment.map(([record]) => record.type),
    ['attachment-start', 'attachment-chunk', 'attachment-chunk', 'attachment-end'],
  );
  assert.deepEqual(
    stagedAttachment.slice(1, 3).map(([record, bytes]) => [record.index, bytes.length]),
    [
      [0, 65536],
      [1, 5],
    ],
  );
  assert.deepEqual(
    Buffer.concat(stagedAttachment.flatMap(([, bytes]) => (bytes ? [bytes] : []))),
    file,
  );
});

test('rejeita truncamento, adulteração, versão divergente e registros depois do manifesto', async () => {
  const raw = lines(await encode());
  const scope = { migration, tables };
  await assert.rejects(validateBackup(raw.slice(0, -1), scope), /Manifesto ausente/);
  await assert.rejects(validateBackup(raw.slice(0, -2), scope), /Anexo incompleto/);
  await assert.rejects(
    validateBackup(raw.toSpliced(3, 1, raw[3].replace('Lazer', 'Outro')), scope),
    /Hash do backup divergente/,
  );
  const wrong = raw.toSpliced(
    -1,
    1,
    JSON.stringify({ ...JSON.parse(raw.at(-1)), schema_version: 2 }),
  );
  await assert.rejects(validateBackup(wrong, scope), /Versão do backup incompatível/);
  await assert.rejects(
    validateBackup(raw, { ...scope, migration: '202611180051' }),
    /Versão do backup incompatível/,
  );
  await assert.rejects(validateBackup([...raw, raw[0]], scope), /Registros após o manifesto/);
});

test('compara contagens, totais e ordem e rejeita centavos ausentes ou numéricos', async () => {
  const raw = lines(await encode());
  const scope = { migration, tables };
  const summary = JSON.parse(raw.at(-1));
  for (const incompatible of [
    { ...summary, rows: { ...summary.rows, 'private.bank_transactions': 3 } },
    {
      ...summary,
      totals: { ...summary.totals, 'private.bank_transactions.cents': '9007199254740992' },
    },
    { ...summary, attachments: 2 },
  ]) {
    await assert.rejects(
      validateBackup(raw.toSpliced(-1, 1, JSON.stringify(incompatible)), scope),
      /Totais do backup divergentes/,
    );
  }
  const moved = raw.toSpliced(0, 2, raw[1], raw[0]);
  await assert.rejects(
    validateBackup(reseal(moved), scope),
    /Ordem das tabelas do backup inválida/,
  );
  const base = { household_id: household, id: target };
  for (const invalid of [base, { ...base, cents: 9007199254740992 }, { ...base, cents: '00' }]) {
    const replaced = raw.toSpliced(3, 1, row('private.bank_transactions', invalid));
    await assert.rejects(validateBackup(reseal(replaced), scope), /Centavos inválidos no backup/);
  }
  await assert.rejects(
    validateBackup([' '.repeat(16 * 1024 * 1024) + raw[0]], scope),
    /Linha do backup inválida/,
  );
});

test('rejeita tabela estranha, família diferente e duplicação de registros mesmo com hash refeito', async () => {
  const raw = lines(await encode());
  const scope = { migration, tables };
  await assert.rejects(
    validateBackup(
      reseal(raw.toSpliced(3, 1, largeRow.replace('private.bank_transactions', 'auth.sessions'))),
      scope,
    ),
    /Tabela não permitida/,
  );
  await assert.rejects(
    validateBackup(reseal(raw.toSpliced(3, 1, largeRow.replace(household, other))), scope),
    /Escopo do backup incompatível/,
  );
  await assert.rejects(
    validateBackup(reseal(raw.toSpliced(4, 0, raw[3])), scope),
    /Registro duplicado/,
  );
  const malformed = raw.toSpliced(3, 1, '{"secret_value": syntax error');
  await assert.rejects(
    validateBackup(malformed, scope),
    (error) => error.message === 'Linha do backup inválida.',
  );
});

test('rejeita a mesma chave composta quando o conteúdo das linhas é diferente', async () => {
  const table = 'private.operation_keys';
  const identity = {
    household_id: household,
    actor_id: member,
    operation: 'opening.propose',
    key: target,
  };
  const input = [
    ...rows.slice(0, 3),
    row(table, { ...identity, result: { version: 1 } }),
    row(table, { ...identity, result: { version: 2 } }),
  ];
  const allowed = [...tables.slice(0, 3), table];
  await assert.rejects(
    Array.fromAsync(encodeBackup({ rows: input, household, migration, tables: allowed })),
    /Registro duplicado/,
  );
  await assert.rejects(validateBackup(input, { migration, tables: allowed }), /Registro duplicado/);
});

test('rejeita anexo fora de ordem, base64 inválido e conteúdo com hash diferente mesmo com manifesto refeito', async () => {
  const raw = lines(await encode());
  const scope = { migration, tables };
  const chunk = raw.findIndex((line) => line.includes('"type":"attachment-chunk"'));
  const record = JSON.parse(raw[chunk]);
  await assert.rejects(
    validateBackup(reseal(raw.toSpliced(chunk + 1, 0, raw[chunk])), scope),
    /Sequência do anexo inválida/,
  );
  await assert.rejects(
    validateBackup(
      reseal(raw.toSpliced(chunk, 1, JSON.stringify({ ...record, data: '!' }))),
      scope,
    ),
    /Bloco do anexo inválido/,
  );
  const changed = Buffer.alloc(65536, 0x55).toString('base64');
  await assert.rejects(
    validateBackup(
      reseal(raw.toSpliced(chunk, 1, JSON.stringify({ ...record, data: changed }))),
      scope,
    ),
    /Hash do anexo divergente/,
  );
  await assert.rejects(
    encode(rows, async function* () {
      yield Buffer.alloc(file.length, 0x55);
    }),
    /Hash do anexo divergente/,
  );
});

test('preserva metadados sem bytes de anexos inativos e recusa metadado ativo malformado', async () => {
  for (const state of ['PENDING', 'DELETE_PENDING', 'DELETED']) {
    const inactive = row('private.financial_evidence', {
      ...evidence,
      state,
      sha256: state === 'PENDING' ? null : sha256,
    });
    const incomplete = await encode(rows.toSpliced(-1, 1, inactive), () =>
      assert.fail('o anexo inativo não deve ser aberto'),
    );
    const raw = lines(incomplete);
    assert(raw.includes(inactive));
    assert.equal((await validateBackup(raw, { migration, tables })).attachments, 0);
  }
  for (const invalid of [
    { ...evidence, state: 'ACTIVE', sha256: null },
    { ...evidence, path: `${other}/${attachment}` },
    { ...evidence, size_bytes: 5242881 },
  ])
    await assert.rejects(
      encode(rows.toSpliced(-1, 1, row('private.financial_evidence', invalid))),
      /Metadados do anexo inválidos/,
    );
});
