'use client';

import { useContext, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { PeriodField } from '@/components/financial-fields';
import { ContentPanel } from '@/components/page-layout';
import { HiddenValues } from '@/components/privacy';
import { Button } from '@/components/ui/button';
import { useHydrated } from '@/components/use-hydrated';
import { formatPeriod, parsePeriod } from '@/domain/dates/civil';
import { exportDatasets, exportFiltersSchema, type ExportFilters } from '@/domain/financial-export';
import { collectFinancialExport } from '../export-client';
import type { ReportInterval } from '../report-navigation';

const origins: Record<string, string> = {
  MANUAL: 'Manual',
  PLUGGY: 'Open Finance',
  CSV: 'CSV',
  OFX: 'OFX',
  ONE_OFF: 'Avulsa',
  RECURRENCE: 'Recorrência',
  CARD_PURCHASE: 'Compra no cartão próprio',
  CASH_LOAN: 'Empréstimo em dinheiro',
  THIRD_PARTY_CARD: 'Cartão de terceiro',
  THIRD_PARTY_ACQUISITION: 'Aquisição no cartão de terceiro',
  BANK: 'Banco',
  CASH: 'Espécie',
  CARD: 'Fatura de cartão',
};
const statuses: Record<string, string> = {
  POSTED: 'Processado',
  PENDING: 'Pendente',
  OPEN: 'Em aberto',
  PARTIAL: 'Parcial',
  PAID: 'Pago',
  ACQUIRED: 'Aquisição registrada',
  CLOSED_BY_ADJUSTMENT: 'Encerrada por ajuste',
  APPROVED: 'Aprovado',
  PROJECTED: 'Projetado',
  CLOSED: 'Encerrada',
  CONFIRMED: 'Confirmada',
  PROVISIONAL: 'Provisória',
  REVERSED: 'Revertida',
};
const dateBasis = {
  TRANSACTIONS: 'Filtro pela data de caixa.',
  OBLIGATIONS: 'Filtro pela competência da obrigação.',
  SHARES: 'Filtro pela competência do rateio.',
  DEBTS: 'Filtro pelo primeiro vencimento da dívida.',
  RECONCILIATIONS: 'Filtro pela data contábil da conciliação.',
} satisfies Record<ExportFilters['dataset'], string>;
type State =
  | { kind: 'idle' | 'cancelled' | 'ready' }
  | { kind: 'running'; progress: { loaded: number; total: number } | null }
  | { kind: 'error'; message: string };
type Issue = { field: 'dataset' | 'from' | 'to'; message: string };

function selectedMonth(input: string) {
  try {
    return `${parsePeriod(input)}-01`;
  } catch {
    return null;
  }
}

function downloadCsv(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

export function ExportEditor({
  period,
  initialRange,
}: {
  period: string;
  initialRange?: ReportInterval;
}) {
  const hidden = useContext(HiddenValues);
  const hydrated = useHydrated();
  const [dataset, setDataset] = useState<ExportFilters['dataset'] | ''>('');
  const [from, setFrom] = useState(() => formatPeriod((initialRange?.from ?? period).slice(0, 7)));
  const [to, setTo] = useState(() => formatPeriod((initialRange?.to ?? period).slice(0, 7)));
  const [status, setStatus] = useState('');
  const [origin, setOrigin] = useState('');
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [issue, setIssue] = useState<Issue | null>(null);
  const active = useRef<AbortController | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const running = state.kind === 'running';
  const choices = dataset ? exportDatasets[dataset] : null;

  useLayoutEffect(() => {
    if (hidden) active.current?.abort();
  }, [hidden]);
  useEffect(
    () => () => {
      const pending = active.current;
      active.current = null;
      pending?.abort();
    },
    [],
  );
  useEffect(() => {
    if (issue) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [issue]);
  useEffect(() => {
    if (hidden) return;
    if (state.kind === 'running') cancel.current?.focus();
    if (state.kind === 'cancelled') submit.current?.focus();
    if (state.kind === 'ready' || state.kind === 'error') feedback.current?.focus();
  }, [hidden, state.kind]);

  function clearFeedback() {
    setIssue(null);
    setState({ kind: 'idle' });
  }

  async function exportCsv(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hydrated || hidden || active.current) return;
    clearFeedback();
    if (!dataset) return setIssue({ field: 'dataset', message: 'Escolha o tipo de arquivo.' });
    const initial = selectedMonth(from);
    const final = selectedMonth(to);
    if (!initial)
      return setIssue({ field: 'from', message: 'Informe o período inicial no formato MM/aaaa.' });
    if (!final)
      return setIssue({ field: 'to', message: 'Informe o período final no formato MM/aaaa.' });
    if (final < initial)
      return setIssue({
        field: 'to',
        message: 'O período final deve ser igual ou posterior ao inicial.',
      });
    const filters = exportFiltersSchema.safeParse({
      dataset,
      from: initial,
      to: final,
      ...(status ? { status } : {}),
      ...(origin ? { origin } : {}),
    });
    if (!filters.success) {
      setState({ kind: 'error', message: 'Revise os períodos e filtros do arquivo escolhido.' });
      return;
    }

    const controller = new AbortController();
    active.current = controller;
    setState({ kind: 'running', progress: null });
    const current = () => active.current === controller && !controller.signal.aborted;
    const abort = () => {
      if (active.current !== controller) return;
      active.current = null;
      setState({ kind: 'cancelled' });
    };
    controller.signal.addEventListener('abort', abort, { once: true });
    try {
      const result = await collectFinancialExport(filters.data, {
        signal: controller.signal,
        onProgress: (loaded, total) => {
          if (current()) setState({ kind: 'running', progress: { loaded, total } });
        },
      });
      if (!current()) return;
      downloadCsv(result.blob, result.filename);
      setState({ kind: 'ready' });
    } catch (error) {
      if (current())
        setState({
          kind: 'error',
          message:
            error instanceof Error && error.message
              ? error.message
              : 'Não foi possível preparar o CSV.',
        });
    } finally {
      controller.signal.removeEventListener('abort', abort);
      if (active.current === controller) active.current = null;
    }
  }

  return (
    <ContentPanel title="Filtros da exportação" description="Inclui os meses inicial e final.">
      <form
        ref={form}
        className="form-fields max-w-2xl"
        method="post"
        noValidate
        onSubmit={exportCsv}
      >
        <fieldset className="form-fields min-w-0" disabled={!hydrated || hidden || running}>
          <div className="field">
            <label htmlFor="report-export-dataset">Tipo de arquivo</label>
            <select
              id="report-export-dataset"
              value={dataset}
              aria-invalid={issue?.field === 'dataset'}
              aria-describedby={
                issue?.field === 'dataset' ? 'report-export-dataset-error' : undefined
              }
              onChange={(event) => {
                const value = event.target.value;
                setDataset(
                  Object.hasOwn(exportDatasets, value) ? (value as ExportFilters['dataset']) : '',
                );
                setStatus('');
                setOrigin('');
                clearFeedback();
              }}
            >
              <option value="">Escolha o tipo</option>
              {Object.entries(exportDatasets).map(([value, option]) => (
                <option key={value} value={value}>
                  {option.label}
                </option>
              ))}
            </select>
            {issue?.field === 'dataset' && (
              <p id="report-export-dataset-error" role="alert">
                {issue.message}
              </p>
            )}
          </div>
          {dataset && <p className="field-help">{dateBasis[dataset]}</p>}
          <div className="summary-grid">
            <PeriodField
              id="report-export-from"
              label="Período inicial"
              value={from}
              error={issue?.field === 'from' ? issue.message : undefined}
              onChange={(event) => {
                setFrom(event.target.value);
                clearFeedback();
              }}
            />
            <PeriodField
              id="report-export-to"
              label="Período final"
              value={to}
              error={issue?.field === 'to' ? issue.message : undefined}
              onChange={(event) => {
                setTo(event.target.value);
                clearFeedback();
              }}
            />
          </div>
          {choices && (
            <div className="summary-grid">
              {choices.statuses.length > 0 && (
                <div className="field">
                  <label htmlFor="report-export-status">Situação</label>
                  <select
                    id="report-export-status"
                    value={status}
                    onChange={(event) => {
                      setStatus(event.target.value);
                      clearFeedback();
                    }}
                  >
                    <option value="">Todas</option>
                    {choices.statuses.map((key) => (
                      <option key={key} value={key}>
                        {statuses[key]}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {choices.origins.length > 0 && (
                <div className="field">
                  <label htmlFor="report-export-origin">Origem</label>
                  <select
                    id="report-export-origin"
                    value={origin}
                    onChange={(event) => {
                      setOrigin(event.target.value);
                      clearFeedback();
                    }}
                  >
                    <option value="">Todas</option>
                    {choices.origins.map((key) => (
                      <option key={key} value={key}>
                        {origins[key]}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}
          <Button ref={submit} type="submit" className="justify-self-start">
            Exportar CSV
          </Button>
        </fieldset>
        {hidden && <p>Mostre os valores para exportar o CSV.</p>}
        {state.kind === 'running' && !hidden && (
          <div className="stack">
            <p role="status">
              {state.progress
                ? `Exportando ${state.progress.loaded} de ${state.progress.total} registros`
                : 'Preparando exportação…'}
            </p>
            {state.progress && state.progress.total > 0 && (
              <progress
                className="w-full"
                aria-label="Progresso da exportação"
                value={state.progress.loaded}
                max={state.progress.total}
              />
            )}
            <Button
              ref={cancel}
              type="button"
              variant="outline"
              className="justify-self-start"
              onClick={() => active.current?.abort()}
            >
              Cancelar exportação
            </Button>
          </div>
        )}
        {state.kind === 'cancelled' && <p role="status">Exportação cancelada.</p>}
        {state.kind === 'ready' && (
          <p ref={feedback} tabIndex={-1} role="status">
            CSV pronto.
          </p>
        )}
        {state.kind === 'error' && (
          <p ref={feedback} tabIndex={-1} role="alert">
            {state.message}
          </p>
        )}
      </form>
    </ContentPanel>
  );
}
