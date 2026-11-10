import 'server-only';
import { createHash } from 'node:crypto';
import Papa from 'papaparse';
import { parseStrict } from 'ofx-js';
import { z } from 'zod';
import {
  statementOptionsSchema,
  statementRowSchema,
  STATEMENT_FILE_LIMIT,
  STATEMENT_ROW_LIMIT,
  type StatementOptions,
  type StatementRow,
} from '@/domain/statement-import';
import { civilDate, parseCivil } from '@/domain/dates/civil';
import { sourceDate } from '@/domain/dates/calendar';
import { decimalToCents } from '@/domain/money/amount';

export class StatementParseError extends Error {
  constructor(row: number, field: string, detail = 'Valor inválido ou formato não suportado.') {
    super(`${row ? `Linha lógica ${row}, ` : ''}campo ${field}: ${detail}`);
  }
}
function read<T>(row: number, field: string, parse: () => T): T {
  try {
    return parse();
  } catch {
    throw new StatementParseError(row, field);
  }
}
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
export function statementMappingHash(input: unknown) {
  const options = statementOptionsSchema.parse(input);
  return hash(
    JSON.stringify(
      options.format === 'OFX'
        ? [options.format, options.encoding]
        : [
            options.format,
            options.encoding,
            options.delimiter,
            options.hasHeader,
            options.dateFormat,
            options.numberFormat,
            options.currency,
            options.columns.date,
            options.columns.description,
            options.columns.amount,
            options.direction.mode === 'SIGNED'
              ? ['SIGNED']
              : [
                  'COLUMN',
                  options.direction.column,
                  options.direction.inValue,
                  options.direction.outValue,
                ],
          ],
    ),
  );
}
function makeRow(ordinal: number, data: Omit<StatementRow, 'ordinal' | 'cents' | 'status'>) {
  const row = statementRowSchema.safeParse({
    ...data,
    ordinal,
    cents: data.originalCurrency === 'BRL' ? data.originalCents.replace(/^-/, '') : null,
    status: 'POSTED',
  });
  if (!row.success)
    throw new StatementParseError(
      ordinal,
      row.error.issues[0]?.path[0] === 'description'
        ? 'descrição'
        : String(row.error.issues[0]?.path[0] ?? 'lançamento'),
    );
  return row.data;
}
function csvRows(text: string, options: Extract<StatementOptions, { format: 'CSV' }>) {
  const parsed = Papa.parse<string[]>(text, {
    delimiter: options.delimiter,
    header: false,
    dynamicTyping: false,
    download: false,
    skipEmptyLines: true,
    preview: STATEMENT_ROW_LIMIT + 2,
  });
  if (parsed.errors.length)
    throw new StatementParseError(
      (parsed.errors[0].row ?? 0) + (options.hasHeader ? 0 : 1),
      'CSV',
      'Aspas ou estrutura de colunas inválidas.',
    );
  const records = options.hasHeader ? parsed.data.slice(1) : parsed.data;
  if (records.length > STATEMENT_ROW_LIMIT)
    throw new StatementParseError(0, 'arquivo', 'Limite de 10.000 registros; segmente o extrato.');
  const width = parsed.data[0]?.length;
  return records.map((fields, index) => {
    const ordinal = index + 1;
    if (fields.length !== width)
      throw new StatementParseError(ordinal, 'CSV', 'Quantidade de colunas inconsistente.');
    const rawDate = fields[options.columns.date];
    const date = read(ordinal, 'data', () =>
      options.dateFormat === 'BR' ? parseCivil(rawDate.trim()) : civilDate.parse(rawDate.trim()),
    );
    const originalCents = read(ordinal, 'valor', () => {
      const value = fields[options.columns.amount].trim();
      const valid =
        options.numberFormat === 'PT_BR'
          ? /^[+-]?(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(value)
          : /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(value);
      if (!valid) throw new Error();
      const decimal =
        options.numberFormat === 'PT_BR'
          ? value.replaceAll('.', '').replace(',', '.')
          : value.replaceAll(',', '');
      return decimalToCents(decimal.replace(/^\+/, ''));
    });
    const direction = read(ordinal, 'direção', () => {
      if (options.direction.mode === 'SIGNED') return originalCents.startsWith('-') ? 'OUT' : 'IN';
      const value = fields[options.direction.column].trim();
      if (value === options.direction.inValue) return 'IN';
      if (value === options.direction.outValue) return 'OUT';
      throw new Error();
    });
    return makeRow(ordinal, {
      externalId: null,
      sourceDateRaw: rawDate,
      dateSemantic: 'CIVIL',
      civilDate: date,
      instant: null,
      description: fields[options.columns.description],
      originalCents,
      originalCurrency: options.currency,
      direction,
    });
  });
}
function ofxDocument(text: string) {
  if (
    /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text) ||
    /<\/?(?:__proto__|constructor|prototype)\b/i.test(text)
  )
    throw new StatementParseError(
      0,
      'estrutura',
      'Declarações e entidades externas não são aceitas.',
    );
  let clean = '';
  let offset = 0;
  let start: number;
  while ((start = text.indexOf('<!--', offset)) !== -1) {
    const end = text.indexOf('-->', start + 4);
    if (end === -1) throw new StatementParseError(0, 'estrutura', 'Comentário incompleto.');
    clean += text.slice(offset, start);
    offset = end + 3;
  }
  clean += text.slice(offset);
  const root = clean.indexOf('<OFX>');
  const end = clean.indexOf('</OFX>');
  if (
    root < 0 ||
    end < root ||
    clean.indexOf('<OFX>', root + 5) !== -1 ||
    clean.indexOf('</OFX>', end + 6) !== -1 ||
    clean.slice(end + 6).trim()
  )
    throw new StatementParseError(
      0,
      'estrutura',
      'É necessário um único documento OFX completo, sem conteúdo adicional.',
    );
  const prefix = clean.slice(0, root).trim();
  if (
    prefix &&
    !prefix.split(/\r?\n/).every((line) => /^[A-Z][A-Z0-9_]*:[^\r\n]*$/.test(line)) &&
    prefix.replace(/<\?(?:xml|OFX)\s[^?]*\?>/g, '').trim()
  )
    throw new StatementParseError(0, 'estrutura', 'Cabeçalho OFX não suportado.');
  return read(0, 'estrutura', () => parseStrict(clean));
}
const status = z.object({ CODE: z.literal('0') });
const transaction = z.object({
  FITID: z.string().trim().min(1).max(200),
  DTPOSTED: z.string().min(1).max(100),
  TRNAMT: z.string().min(1).max(32),
  NAME: z.string().optional(),
  MEMO: z.string().optional(),
  CURRENCY: z.object({ CURSYM: z.string().regex(/^[A-Z]{3}$/) }).optional(),
  CORRECTFITID: z.string().optional(),
  CORRECTACTION: z.string().optional(),
});
const statement = z.object({
  CURDEF: z.string().regex(/^[A-Z]{3}$/),
  BANKACCTFROM: z.object({ ACCTID: z.string().min(1).max(200) }).optional(),
  CCACCTFROM: z.object({ ACCTID: z.string().min(1).max(200) }).optional(),
  BANKTRANLIST: z
    .object({
      STMTTRN: z.union([z.unknown().array(), z.record(z.string(), z.unknown())]).optional(),
    })
    .optional(),
});
function ofxDate(raw: string, ordinal: number) {
  return read(ordinal, 'DTPOSTED', () => {
    if (/^\d{8}$/.test(raw)) return sourceDate(raw, 'civil');
    const match =
      /^(\d{8})(\d{2})(\d{2})(\d{2})(?:\.(\d{1,3}))?\[([+-]?\d{1,2}(?:\.\d{1,2})?)(?::[A-Za-z][A-Za-z0-9_+-]{0,29})?\]$/.exec(
        raw,
      );
    if (!match) throw new Error();
    const date = sourceDate(match[1], 'civil').civil;
    const anchor = sourceDate(
      `${date}T${match[2]}:${match[3]}:${match[4]}.${(match[5] ?? '').padEnd(3, '0')}Z`,
      'instant',
    ).instant;
    const [hours, fraction = ''] = match[6].replace(/^[+-]/, '').split('.');
    const offset = Number(hours) * 3600000 + Number(fraction.padEnd(2, '0')) * 36000;
    if (offset > 12 * 3600000) throw new Error();
    const instant = new Date(
      Date.parse(anchor!) - (match[6].startsWith('-') ? -offset : offset),
    ).toISOString();
    return { ...sourceDate(instant, 'instant'), raw };
  });
}
function ofxRows(text: string) {
  const document = ofxDocument(text);
  const root = read(0, 'estrutura', () =>
    z
      .strictObject({
        SIGNONMSGSRSV1: z.object({ SONRS: z.object({ STATUS: status }) }).optional(),
        BANKMSGSRSV1: z.object({ STMTTRNRS: z.unknown() }).optional(),
        CREDITCARDMSGSRSV1: z.object({ CCSTMTTRNRS: z.unknown() }).optional(),
      })
      .parse(document.OFX),
  );
  const entries = [root.BANKMSGSRSV1?.STMTTRNRS, root.CREDITCARDMSGSRSV1?.CCSTMTTRNRS]
    .filter((value) => value !== undefined)
    .flatMap((value) => (Array.isArray(value) ? value : [value]));
  if (entries.length !== 1)
    throw new StatementParseError(
      0,
      'estrutura',
      'Envie um extrato de uma única conta BANK ou CREDIT_CARD.',
    );
  const entry = read(0, 'estrutura', () =>
    z
      .object({ STATUS: status, STMTRS: statement.optional(), CCSTMTRS: statement.optional() })
      .parse(entries[0]),
  );
  const account = entry.STMTRS ?? entry.CCSTMTRS;
  if (
    !account ||
    !!entry.STMTRS === !!entry.CCSTMTRS ||
    !!account.BANKACCTFROM === !!account.CCACCTFROM
  )
    throw new StatementParseError(0, 'conta', 'Extrato ou conta não suportado.');
  if ((entry.STMTRS && !account.BANKACCTFROM) || (entry.CCSTMTRS && !account.CCACCTFROM))
    throw new StatementParseError(0, 'conta', 'Tipo da conta incompatível com o extrato.');
  const sourceAccountType = entry.STMTRS ? ('BANK' as const) : ('CREDIT_CARD' as const);
  const reference = account.BANKACCTFROM?.ACCTID ?? account.CCACCTFROM!.ACCTID;
  const sourceAccountReference = `${entry.STMTRS ? 'BANK' : 'CREDIT_CARD'} ••••${reference.slice(-4)}`;
  const transactions = account.BANKTRANLIST?.STMTTRN;
  const records =
    transactions === undefined ? [] : Array.isArray(transactions) ? transactions : [transactions];
  if (records.length > STATEMENT_ROW_LIMIT)
    throw new StatementParseError(0, 'arquivo', 'Limite de 10.000 registros; segmente o extrato.');
  const rows = records.map((value, index) => {
    const ordinal = index + 1;
    const checked = transaction.safeParse(value);
    if (!checked.success)
      throw new StatementParseError(
        ordinal,
        checked.error.issues[0]?.path.join('.') || 'lançamento OFX',
      );
    const record = checked.data;
    if (record.CORRECTFITID || record.CORRECTACTION)
      throw new StatementParseError(
        ordinal,
        'CORRECTFITID',
        'Correções automáticas não são suportadas por este formato.',
      );
    const date = ofxDate(record.DTPOSTED, ordinal);
    const originalCents = read(ordinal, 'TRNAMT', () => {
      if (!/^[+-]?\d+(?:[.,]\d{1,2})?$/.test(record.TRNAMT.trim())) throw new Error();
      return decimalToCents(record.TRNAMT.trim().replace(/^\+/, '').replace(',', '.'));
    });
    return makeRow(ordinal, {
      externalId: record.FITID,
      sourceDateRaw: date.raw,
      dateSemantic: date.semantic === 'civil' ? 'CIVIL' : 'INSTANT',
      civilDate: date.civil,
      instant: date.instant,
      description: [...new Set([record.NAME, record.MEMO].filter((text) => text?.trim()))].join(
        ' · ',
      ),
      originalCents,
      originalCurrency: record.CURRENCY?.CURSYM ?? account.CURDEF,
      direction: originalCents.startsWith('-') ? 'OUT' : 'IN',
    });
  });
  return { rows, sourceAccountReference, sourceAccountType, currency: account.CURDEF };
}
export function parseStatementFile(bytes: Uint8Array, input: unknown) {
  const options = read(0, 'opções', () => statementOptionsSchema.parse(input));
  if (!bytes.length) throw new StatementParseError(0, 'arquivo', 'Arquivo vazio.');
  if (bytes.length > STATEMENT_FILE_LIMIT)
    throw new StatementParseError(0, 'arquivo', 'Limite de 2 MiB; segmente o extrato.');
  const text = read(0, 'encoding', () =>
    new TextDecoder(options.encoding, { fatal: true }).decode(bytes),
  );
  if (text.includes('\u0000'))
    throw new StatementParseError(0, 'arquivo', 'Conteúdo binário ou caractere NUL não suportado.');
  const parsed =
    options.format === 'CSV'
      ? {
          rows: csvRows(text, options),
          sourceAccountReference: null,
          sourceAccountType: null,
          currency: options.currency,
        }
      : ofxRows(text);
  if (!parsed.rows.length) throw new StatementParseError(0, 'arquivo', 'Arquivo sem lançamentos.');
  return {
    ...parsed,
    format: options.format,
    options,
    fileHash: hash(bytes),
    mappingHash: statementMappingHash(options),
    fileBytes: bytes.length,
    totalRows: parsed.rows.length,
  };
}
