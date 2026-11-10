import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { parseStatementFile, statementMappingHash } from '@/server/imports/parser';
import { statementOptionsSchema } from '@/domain/statement-import';

vi.mock('server-only', () => ({}));
const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/statements/${name}`, import.meta.url));
const csv = statementOptionsSchema.parse({
  format: 'CSV',
  encoding: 'utf-8',
  delimiter: ';',
  hasHeader: true,
  dateFormat: 'BR',
  numberFormat: 'PT_BR',
  currency: 'BRL',
  columns: { date: 0, description: 1, amount: 2 },
  direction: { mode: 'SIGNED' },
});
const ofx = statementOptionsSchema.parse({ format: 'OFX', encoding: 'utf-8' });
const text = (value: string) => new TextEncoder().encode(value);

test('US-04-06: CSV preserva aspas, quebras e compras legítimas iguais; hashes vinculam bytes/opções', () => {
  const bytes = fixture('quoted.csv');
  const parsed = parseStatementFile(bytes, csv);
  expect(parsed.rows).toHaveLength(3);
  expect(parsed.rows[0]).toMatchObject({
    ordinal: 1,
    description: 'Mercado; "Família"\ncompra sintética',
    originalCents: '-123456',
    cents: '123456',
    civilDate: '2026-11-10',
    direction: 'OUT',
    externalId: null,
  });
  expect(parsed.rows.slice(1).map((row) => row.ordinal)).toEqual([2, 3]);
  expect(parsed.rows[1].description).toBe(parsed.rows[2].description);
  expect(parseStatementFile(bytes, { ...csv }).fileHash).toBe(parsed.fileHash);
  expect(parseStatementFile(text(bytes.toString().replace(/\n/g, '\r\n')), csv).fileHash).not.toBe(
    parsed.fileHash,
  );
  expect(statementMappingHash({ ...csv })).toBe(parsed.mappingHash);
  expect(
    statementMappingHash({
      format: 'CSV',
      direction: { mode: 'SIGNED' },
      columns: { amount: 2, description: 1, date: 0 },
      currency: 'BRL',
      numberFormat: 'PT_BR',
      dateFormat: 'BR',
      hasHeader: true,
      delimiter: ';',
      encoding: 'utf-8',
    }),
  ).toBe(parsed.mappingHash);
  expect(statementMappingHash({ ...csv, encoding: 'windows-1252' })).not.toBe(parsed.mappingHash);
});
test('US-04-06: CSV Windows-1252, ponto decimal e direção explícita não adivinham conversão', () => {
  const bytes = Buffer.from('2026-11-10;Caf\xe9;1,234.56;D\n', 'latin1');
  const parsed = parseStatementFile(bytes, {
    format: 'CSV',
    encoding: 'windows-1252',
    delimiter: ';',
    hasHeader: false,
    dateFormat: 'ISO',
    numberFormat: 'EN_US',
    currency: 'USD',
    columns: { date: 0, description: 1, amount: 2 },
    direction: { mode: 'COLUMN', column: 3, inValue: 'C', outValue: 'D' },
  });
  expect(parsed.rows[0]).toMatchObject({
    description: 'Café',
    originalCents: '123456',
    originalCurrency: 'USD',
    cents: null,
    direction: 'OUT',
  });
  expect(() => parseStatementFile(bytes, { ...csv, hasHeader: false })).toThrow(/encoding/i);
});
test('US-04-06 / CT-49: OFX SGML/XML preserva FITID, conta mascarada, data civil e instante Fortaleza', () => {
  const bank = parseStatementFile(fixture('bank.ofx'), ofx);
  expect(bank.sourceAccountReference).toContain('1234');
  expect(bank.sourceAccountReference).not.toContain('0000001234');
  expect(bank.rows[0]).toMatchObject({
    externalId: 'synthetic-1',
    sourceDateRaw: '20261110',
    civilDate: '2026-11-10',
    dateSemantic: 'CIVIL',
    instant: null,
    cents: '12095',
  });
  expect(bank.rows[1]).toMatchObject({
    sourceDateRaw: '20261110010000.000[0:GMT]',
    civilDate: '2026-11-09',
    dateSemantic: 'INSTANT',
    instant: '2026-11-10T01:00:00.000Z',
    cents: '1000',
  });
  const card = parseStatementFile(fixture('card.ofx'), ofx);
  expect(card.rows[0]).toMatchObject({
    civilDate: '2026-11-10',
    instant: '2026-11-10T04:00:00.000Z',
    originalCurrency: 'USD',
    originalCents: '-999',
    cents: null,
    direction: 'OUT',
  });
});
test('US-04-06: tipo de conta OFX corresponde ao branch e nunca é inferido da referência mascarada', () => {
  expect(parseStatementFile(fixture('bank.ofx'), ofx)).toMatchObject({ sourceAccountType: 'BANK' });
  expect(parseStatementFile(fixture('card.ofx'), ofx)).toMatchObject({
    sourceAccountType: 'CREDIT_CARD',
  });
  expect(parseStatementFile(fixture('quoted.csv'), csv)).toMatchObject({ sourceAccountType: null });
});
test('US-04-06: branch BANK/CREDIT_CARD com agregado de conta incompatível é recusado', () => {
  for (const [name, before, after] of [
    ['bank.ofx', 'BANKACCTFROM', 'CCACCTFROM'],
    ['card.ofx', 'CCACCTFROM', 'BANKACCTFROM'],
  ])
    expect(() =>
      parseStatementFile(text(fixture(name).toString().replaceAll(before, after)), ofx),
    ).toThrow(/conta|estrutura/i);
});
test('US-04-06: centavos no limite são exatos e Windows-1252 preserva Euro e aspas especiais', () => {
  const parsed = parseStatementFile(
    text('Data;Descrição;Valor\n10/11/2026;Limite;9.999.999.999.999,99\n'),
    csv,
  );
  expect(parsed.rows[0].cents).toBe('999999999999999');
  expect(() =>
    parseStatementFile(text('Data;Descrição;Valor\n10/11/2026;Acima;10.000.000.000.000,00\n'), csv),
  ).toThrow(/valor/i);
  const bytes = Buffer.concat([
    Buffer.from('2026-11-10;Caf\xe9 ', 'latin1'),
    Buffer.from([0x80, 0x20, 0x93, 0x78, 0x94]),
    Buffer.from(';1.00\n'),
  ]);
  const options = {
    format: 'CSV',
    encoding: 'windows-1252',
    delimiter: ';',
    hasHeader: false,
    dateFormat: 'ISO',
    numberFormat: 'EN_US',
    currency: 'BRL',
    columns: { date: 0, description: 1, amount: 2 },
    direction: { mode: 'SIGNED' },
  };
  expect(parseStatementFile(bytes, options).rows[0].description).toBe('Café € “x”');
});
test('US-04-06: OFX rejeita timezone ausente, estruturas múltiplas, entidades e lixo sem HTTP', () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  const raw = fixture('bank.ofx').toString();
  try {
    for (const invalid of [
      raw.replace('20261110<TRNAMT>', '20261110010000<TRNAMT>'),
      raw.replace('20261110<TRNAMT>', '20260230<TRNAMT>'),
      raw.replace('</OFX>', '<STMTTRNRS><STMTRS/></STMTTRNRS></OFX>'),
      raw + '<OFX></OFX>',
      raw + 'trailing',
      raw.replace('<OFX>', '<!DOCTYPE OFX SYSTEM "https://untrusted.invalid/entity"><OFX>'),
      raw.replace('<OFX>', '<OFX><__proto__><polluted>yes</polluted></__proto__>'),
      raw.replace('<FITID>synthetic-1', '<FITID>'),
      raw.replace('<TRNAMT>-120.95', '<TRNAMT>-120.951'),
    ])
      expect(() => parseStatementFile(text(invalid), ofx)).toThrow(/campo|estrutura|formato/i);
    expect(fetch).not.toHaveBeenCalled();
    expect({}).not.toHaveProperty('polluted');
  } finally {
    fetch.mockRestore();
  }
});
test('US-04-06: limites, linhas inválidas e fórmulas nunca mudam valores silenciosamente', () => {
  for (const content of [
    'Data;Descrição;Valor\n10/11/2026;Compra;1,234\n',
    'Data;Descrição;Valor\n31/02/2026;Compra;10,00\n',
    'Data;Descrição;Valor\n10/11/2026;Compra;=2+2\n',
    'Data;Descrição;Valor\n10/11/2026;"aspas;10,00\n',
    'Data;Descrição;Valor\n10/11/2026;Compra\n',
  ])
    expect(() => parseStatementFile(text(content), csv)).toThrow(/Linha|campo/i);
  const literal = parseStatementFile(
    text('Data;Descrição;Valor\n10/11/2026;=HYPERLINK("https://untrusted.invalid");-1,00\n'),
    csv,
  );
  expect(literal.rows[0].description).toBe('=HYPERLINK("https://untrusted.invalid")');
  expect(() => parseStatementFile(new Uint8Array(2097153), csv)).toThrow(/2 MiB/);
  expect(() => parseStatementFile(text(''), csv)).toThrow(/vazio/);
  const record = '10/11/2026;Compra;1,00\n';
  expect(
    parseStatementFile(text(record.repeat(10000)), { ...csv, hasHeader: false }).rows,
  ).toHaveLength(10000);
  expect(() =>
    parseStatementFile(text(record.repeat(10001)), { ...csv, hasHeader: false }),
  ).toThrow(/10.000/);
});
test('US-04-06: NUL em arquivo não é sanitizado nem enviado para JSONB', () => {
  expect(() =>
    parseStatementFile(text('Data;Descrição;Valor\n10/11/2026;Compra\u0000binária;1,00\n'), csv),
  ).toThrow(/campo arquivo/);
});
test('US-04-06: comentários fechados e texto escapado não viram outro documento ou requisição', () => {
  const raw = fixture('bank.ofx').toString();
  const commented = raw
    .replace('<OFX>', '<!-- comentário com <OFX></OFX> -->\n<OFX>')
    .replace('Compra sintética', 'Compra &lt;OFX&gt;');
  expect(parseStatementFile(text(commented), ofx).rows[0].description).toBe('Compra <OFX>');
  for (const invalid of [
    raw + '<!-- comentário incompleto',
    raw.replace('OFXHEADER:100', '<HTML>'),
    raw.replace('<FITID>synthetic-1', '<FITID>synthetic-1<CORRECTACTION>DELETE'),
  ])
    expect(() => parseStatementFile(text(invalid), ofx)).toThrow(/campo/);
});
test('US-04-06: múltiplos statements reais, conta ausente e status recusado não produzem importação parcial', () => {
  const raw = fixture('bank.ofx').toString();
  const statement = raw.match(/<STMTTRNRS>.*<\/STMTTRNRS>/s)![0];
  for (const invalid of [
    raw.replace('</BANKMSGSRSV1>', `${statement}</BANKMSGSRSV1>`),
    raw.replace(/<BANKACCTFROM>.*?<\/BANKACCTFROM>/s, ''),
    raw.replace('<CODE>0', '<CODE>2000'),
  ])
    expect(() => parseStatementFile(text(invalid), ofx)).toThrow(/campo/);
});
test('US-04-06: erros identificam registro e campo sem incluir conteúdo bruto do arquivo', () => {
  expect(() =>
    parseStatementFile(text('Data;Descrição;Valor\n10/11/2026;"incompleta;1,00\n'), csv),
  ).toThrow(/Linha lógica 1, campo CSV/);
  expect(() => parseStatementFile(text('Data;Descrição;Valor\n10/11/2026;;1,00\n'), csv)).toThrow(
    /Linha lógica 1, campo descrição/,
  );
  expect(() =>
    parseStatementFile(
      text(fixture('card.ofx').toString().replace('<FITID>synthetic-card-1</FITID>', '')),
      ofx,
    ),
  ).toThrow(/Linha lógica 1, campo FITID/);
});
