'use client';

import { useEffect, useRef, useState } from 'react';
import { PeriodField } from '@/components/financial-fields';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { formatCivil, formatPeriod, parsePeriod } from '@/domain/dates/civil';
import type { ReconciliationTargets } from '@/domain/payment-match';
import { listAllocationTargets } from '../actions';

type Target = ReconciliationTargets['rows'][number];
export function AllocationTargets({
  period,
  debtOnly,
  selected,
  disabled,
  onAdd,
}: {
  period: string;
  debtOnly?: true;
  selected: string[];
  disabled: boolean;
  onAdd: (target: Target) => void;
}) {
  const [month, setMonth] = useState(() => formatPeriod(period.slice(0, 7)));
  const [choice, setChoice] = useState('');
  const [found, setFound] = useState<{
    period: string;
    debtOnly?: true;
    data: ReconciliationTargets;
  } | null>(null);
  const result = found?.debtOnly === debtOnly ? found : null;
  const [error, setError] = useState('');
  const [dateError, setDateError] = useState('');
  const [pending, setPending] = useState(false);
  const sending = useRef(false);
  const periodField = useRef<HTMLInputElement>(null);
  const choices = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    if (result) choices.current?.focus();
  }, [result]);

  async function search(page: number, targetPeriod?: string) {
    if (disabled || sending.current) return;
    let value = targetPeriod;
    try {
      value ??= `${parsePeriod(month)}-01`;
    } catch {
      setDateError('Informe a competência no formato MM/aaaa.');
      periodField.current?.focus();
      return;
    }
    sending.current = true;
    setPending(true);
    setError('');
    setDateError('');
    setChoice('');
    try {
      const response = await listAllocationTargets({
        period: value,
        page,
        ...(debtOnly && { debtOnly }),
      });
      if (response.ok) setFound({ period: value, debtOnly, data: response.data });
      else {
        setFound(null);
        setError(response.message);
      }
    } catch {
      setFound(null);
      setError('Não foi possível consultar as obrigações. Tente novamente.');
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  const rows = result?.data.rows.filter(({ id }) => !selected.includes(id)) ?? [];
  const last = Math.max(1, Math.ceil((result?.data.total ?? 0) / (result?.data.pageSize ?? 20)));
  const available = rows.find(({ id }) => id === choice);
  return (
    <fieldset className="form-fields" disabled={disabled || pending}>
      <PeriodField
        ref={periodField}
        id="allocation-period"
        label="Competência das obrigações"
        value={month}
        error={dateError}
        onChange={(event) => {
          setMonth(event.target.value);
          setChoice('');
          setFound(null);
        }}
      />
      <Button
        type="button"
        variant="outline"
        className="justify-self-start"
        onClick={() => search(1)}
      >
        Buscar obrigações
      </Button>
      {pending && <p role="status">Buscando obrigações…</p>}
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <div className="field">
            <label htmlFor="allocation-choice">Obrigações da competência</label>
            <select
              ref={choices}
              id="allocation-choice"
              value={choice}
              onChange={(event) => setChoice(event.target.value)}
            >
              <option value="">Escolha uma obrigação</option>
              {rows.map(({ id, description, dueDate }) => (
                <option key={id} value={id}>
                  {description} · {formatCivil(dueDate)}
                </option>
              ))}
            </select>
          </div>
          {rows.length === 0 && (
            <p role="status">Nenhuma obrigação adicional disponível nesta página.</p>
          )}
          <Button
            type="button"
            variant="outline"
            className="justify-self-start"
            disabled={!available}
            onClick={() => {
              if (available) {
                onAdd(available);
                setChoice('');
              }
            }}
          >
            Adicionar obrigação
          </Button>
          {last > 1 && (
            <nav className="pagination" aria-label="Paginação · Obrigações da competência">
              <Button
                type="button"
                variant="outline"
                size="icon"
                disabled={result.data.page <= 1}
                aria-label="Página anterior"
                onClick={() => search(result.data.page - 1, result.period)}
              >
                <Icon name="arrow-left" />
              </Button>
              <span>
                Página {result.data.page} de {last}
              </span>
              <Button
                type="button"
                variant="outline"
                size="icon"
                disabled={result.data.page >= last}
                aria-label="Próxima página"
                onClick={() => search(result.data.page + 1, result.period)}
              >
                <Icon name="arrow-right" />
              </Button>
            </nav>
          )}
        </>
      )}
    </fieldset>
  );
}
