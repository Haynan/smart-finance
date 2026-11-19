import { z } from 'zod';
import { civilDate } from './dates/civil';
import { incomePeriod } from './money/income';

const commitmentOrigins = [
  'ONE_OFF',
  'RECURRENCE',
  'CARD_PURCHASE',
  'CASH_LOAN',
  'THIRD_PARTY_CARD',
  'THIRD_PARTY_ACQUISITION',
];

export const exportDatasets = {
  TRANSACTIONS: {
    label: 'Lançamentos',
    slug: 'lancamentos',
    origins: ['MANUAL', 'PLUGGY', 'CSV', 'OFX'],
    statuses: ['POSTED', 'PENDING'],
    columns: [
      'id',
      'versao',
      'data_caixa',
      'competencia',
      'descricao',
      'origem',
      'situacao',
      'direcao',
      'tipo_economico',
      'valor_centavos',
      'moeda',
      'conta_id',
      'categoria_id',
    ],
  },
  OBLIGATIONS: {
    label: 'Obrigações',
    slug: 'obrigacoes',
    origins: commitmentOrigins,
    statuses: ['OPEN', 'PARTIAL', 'PAID', 'ACQUIRED', 'CLOSED_BY_ADJUSTMENT'],
    columns: [
      'id',
      'versao',
      'compromisso_id',
      'origem',
      'situacao',
      'competencia',
      'vencimento',
      'descricao',
      'total_centavos',
      'pago_centavos',
      'aberto_centavos',
    ],
  },
  SHARES: {
    label: 'Rateios',
    slug: 'rateios',
    origins: commitmentOrigins,
    statuses: ['APPROVED', 'PROJECTED'],
    columns: [
      'obrigacao_id',
      'versao',
      'componente_id',
      'posicao',
      'tipo_componente',
      'integrante_id',
      'origem',
      'situacao',
      'competencia',
      'vencimento',
      'descricao',
      'valor_centavos',
      'peso',
    ],
  },
  DEBTS: {
    label: 'Dívidas',
    slug: 'dividas',
    origins: ['CASH_LOAN', 'THIRD_PARTY_CARD'],
    statuses: ['OPEN', 'CLOSED'],
    columns: [
      'id',
      'versao',
      'origem',
      'situacao',
      'situacao_acordo',
      'descricao',
      'credor',
      'vencimento_inicial',
      'vencimento_final',
      'vencimento_seguinte',
      'saldo_centavos',
      'parcelas_restantes',
    ],
  },
  RECONCILIATIONS: {
    label: 'Conciliações',
    slug: 'conciliacoes',
    origins: ['BANK', 'CASH', 'CARD'],
    statuses: ['CONFIRMED', 'PROVISIONAL', 'REVERSED'],
    columns: [
      'id',
      'versao',
      'origem',
      'situacao',
      'data_contabil',
      'data_caixa',
      'lancamento_id',
      'fatura_id',
      'transferencia_id',
      'total_centavos',
      'aplicado_centavos',
      'pendente_centavos',
    ],
  },
};

export const exportPageSize = 50;
const datasetSchema = z.enum(['TRANSACTIONS', 'OBLIGATIONS', 'SHARES', 'DEBTS', 'RECONCILIATIONS']);
export const exportFiltersSchema = z
  .strictObject({
    dataset: datasetSchema,
    from: incomePeriod,
    to: incomePeriod,
    origin: z.string().optional(),
    status: z.string().optional(),
  })
  .refine(({ dataset, from, to, origin, status }) => {
    const options: { origins: readonly string[]; statuses: readonly string[] } =
      exportDatasets[dataset];
    return (
      from <= to &&
      (origin === undefined || options.origins.includes(origin)) &&
      (status === undefined || options.statuses.includes(status))
    );
  });

export const exportCursorSchema = z.strictObject({
  date: civilDate,
  key: z.string().regex(/^[A-Za-z0-9:_-]{1,200}$/),
});
export const exportRequestSchema = z.strictObject({
  filters: exportFiltersSchema,
  cursor: exportCursorSchema.nullable(),
});
export const exportPageSchema = z.object({
  rows: z.array(z.array(z.string().max(1000).nullable()).max(13)).max(exportPageSize),
  next: exportCursorSchema.nullable(),
  source: z
    .object({
      total: z.number().int().nonnegative(),
      stamp: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .nullable(),
});

export type ExportFilters = z.infer<typeof exportFiltersSchema>;
export type ExportCursor = z.infer<typeof exportCursorSchema>;
export type ExportSource = NonNullable<z.infer<typeof exportPageSchema>['source']>;

export function encodeCsvCell(value: string | null, cents = false) {
  if (value === null) return '""';
  if (cents && !/^(0|-?[1-9]\d*)$/.test(value)) throw new RangeError('Centavos inválidos.');
  // A aspa tipográfica evita usar o apóstrofo de formatação da planilha.
  const prefix =
    !cents && /^[\p{Z}\p{Cf}\p{Cc}']*[=+@\-\t\r\n]/u.test(value.normalize('NFKC')) ? '’' : '';
  return `"${prefix}${value.replaceAll('"', '""')}"`;
}

export function encodeExportRow(columns: string[], values: (string | null)[]) {
  if (columns.length !== values.length) throw new RangeError('Colunas da exportação inválidas.');
  return columns
    .map((column, index) => {
      const value = values[index];
      if (
        value !== null &&
        (column === 'competencia' || column.startsWith('data_') || column.startsWith('vencimento'))
      )
        civilDate.parse(value);
      return encodeCsvCell(value, column.endsWith('_centavos'));
    })
    .join(';');
}
