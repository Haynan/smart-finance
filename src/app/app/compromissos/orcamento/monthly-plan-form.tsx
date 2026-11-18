'use client';

import { useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { CivilDateField, MoneyField } from '@/components/financial-fields';
import { PrivateLink } from '@/components/private-link';
import { HiddenValues } from '@/components/privacy';
import { Button } from '@/components/ui/button';
import { useHydrated } from '@/components/use-hydrated';
import { formatCivil, formatPeriod, parseCivil } from '@/domain/dates/civil';
import { formatBRL } from '@/domain/money/format';
import { monthlyPlanEntrySchema, type MonthlyPlanEntry } from '@/domain/monthly-plan';
import { moneyInput } from '@/domain/purchase-fields';
import { saveMonthlyPlanEntry } from './actions';
import { budgetRoute } from './monthly-plan-query';

export type BudgetCategory = {
  id: string;
  name: string;
  limitCents: string | null;
  limitVersion: number | null;
};
export type ExpectedIncome = {
  id: string;
  description: string;
  expectedOn: string;
  cents: string;
  version: number;
};
type Editor =
  | { kind: 'LIMIT'; categories: BudgetCategory[] }
  | { kind: 'INCOME'; current: ExpectedIncome | null };
type Draft = {
  categoryId: string;
  description: string;
  expectedOn: string;
  cents: string;
  reason: string;
};
type Request = { payload: MonthlyPlanEntry; version: number; key: string; reason: string };
const messages: Partial<Record<keyof Draft, string>> = {
  categoryId: 'Escolha uma categoria.',
  description: 'Informe uma descrição de 3 a 200 caracteres.',
  expectedOn: 'Informe uma data no formato dd/MM/aaaa.',
  reason: 'Informe uma justificativa de 3 a 500 caracteres.',
};
const unknownMessage = 'Resultado não confirmado. Tente novamente com estes dados.';
const empty: Draft = { categoryId: '', description: '', expectedOn: '', cents: '', reason: '' };

function inputMoney(cents: string | null) {
  return cents === null ? '' : formatBRL(cents).replace(/^R\$\s*/, '');
}

function InputField({
  id,
  label,
  error,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error && (
        <p id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function MonthlyPlanForm({
  entry,
  period,
  shell = '',
}: {
  entry: Editor;
  period: string;
  shell?: string;
}) {
  const router = useRouter();
  const hidden = useContext(HiddenValues);
  const hydrated = useHydrated();
  const current = entry.kind === 'INCOME' ? entry.current : null;
  const isLimit = entry.kind === 'LIMIT';
  const prefix = isLimit ? 'monthly-limit' : 'expected-income';
  const [draft, setDraft] = useState<Draft>(() =>
    current
      ? {
          ...empty,
          description: current.description,
          expectedOn: formatCivil(current.expectedOn),
          cents: inputMoney(current.cents),
        }
      : empty,
  );
  const [baseVersion, setBaseVersion] = useState(current?.version ?? 0);
  const [errors, setErrors] = useState<Partial<Draft>>({});
  const [message, setMessage] = useState('');
  const [receipt, setReceipt] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [locked, setLocked] = useState(false);
  const [conflict, setConflict] = useState(false);
  const sending = useRef(false);
  const request = useRef<Request | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const receiptNode = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (Object.keys(errors).length)
      form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [errors]);
  useEffect(() => {
    if (receipt) receiptNode.current?.focus();
  }, [receipt]);

  const latestVersion =
    entry.kind === 'LIMIT'
      ? (entry.categories.find(({ id }) => id === draft.categoryId)?.limitVersion ?? 0)
      : (entry.current?.version ?? 0);
  const success = isLimit ? 'Limite salvo.' : 'Receita prevista salva.';
  const movedQuery = new URLSearchParams(shell);
  if (receipt) movedQuery.set('periodo', receipt.slice(0, 7));

  function change(values: Partial<Draft>) {
    request.current = null;
    setReceipt(null);
    setDraft((previous) => ({ ...previous, ...values }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hydrated || hidden || sending.current || conflict) return;
    const issues: Partial<Draft> = {};
    const money = moneyInput.safeParse(draft.cents);
    let expectedOn = '';
    if (!isLimit) {
      try {
        expectedOn = parseCivil(draft.expectedOn);
      } catch {
        issues.expectedOn = messages.expectedOn;
      }
    }
    const reason = draft.reason.trim();
    if (reason.length < 3 || reason.length > 500) issues.reason = messages.reason;
    const cents = money.success ? money.data : '';
    const parsed = monthlyPlanEntrySchema.safeParse(
      isLimit
        ? { kind: 'LIMIT', period, categoryId: draft.categoryId, cents }
        : {
            kind: 'INCOME',
            id: current?.id ?? null,
            period: `${expectedOn.slice(0, 7)}-01`,
            description: draft.description,
            expectedOn,
            cents,
          },
    );
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const field = issue.path[0] as keyof Draft;
        if (field === 'cents') {
          issues.cents = isLimit
            ? 'Informe um limite em reais, incluindo zero se for o caso.'
            : 'Informe um valor em reais, maior que zero.';
        } else if (messages[field]) issues[field] = messages[field];
      }
    }
    setErrors(issues);
    setMessage(
      !parsed.success && !Object.keys(issues).length ? 'Revise os dados do planejamento.' : '',
    );
    setReceipt(null);
    if (!parsed.success || Object.keys(issues).length) return;
    request.current ??= {
      payload: parsed.data,
      version: baseVersion,
      key: crypto.randomUUID(),
      reason,
    };
    sending.current = true;
    setPending(true);
    try {
      const result = await saveMonthlyPlanEntry(request.current);
      if (result.ok) {
        request.current = null;
        setLocked(false);
        if (isLimit || current) {
          setBaseVersion(result.version);
          setDraft((previous) => ({ ...previous, reason: '' }));
        } else {
          setBaseVersion(0);
          setDraft(empty);
        }
        setReceipt(parsed.data.period);
        router.refresh();
        return;
      }
      const unknown = result.code === 'PROVIDER_UNAVAILABLE';
      setLocked(unknown);
      setMessage(unknown ? unknownMessage : result.message);
      if (result.code === 'VERSION_CONFLICT') {
        setConflict(true);
        router.refresh();
      }
    } catch {
      setLocked(true);
      setMessage(unknownMessage);
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  if (hidden)
    return (
      <p role="status">
        Mostre os valores para editar o planejamento. Seu rascunho foi preservado.
      </p>
    );
  const props = (field: keyof Draft) => ({
    id: `${prefix}-${field}`,
    'aria-invalid': !!errors[field],
    'aria-describedby': errors[field] ? `${prefix}-${field}-error` : undefined,
    value: draft[field],
  });
  return (
    <form ref={form} className="form-fields max-w-xl" method="post" noValidate onSubmit={submit}>
      {message && <p role="alert">{message}</p>}
      {receipt && (
        <div>
          <p ref={receiptNode} role="status" tabIndex={-1}>
            {success}
          </p>
          {receipt !== period && (
            <PrivateLink
              className="action-link !inline-flex min-h-11 items-center"
              href={`${budgetRoute}?${movedQuery}`}
            >
              Ver {formatPeriod(receipt.slice(0, 7))}
            </PrivateLink>
          )}
        </div>
      )}
      <fieldset className="form-fields" disabled={!hydrated || pending || locked}>
        {entry.kind === 'LIMIT' ? (
          <InputField id={`${prefix}-categoryId`} label="Categoria" error={errors.categoryId}>
            <select
              {...props('categoryId')}
              onChange={(event) => {
                const category = entry.categories.find(({ id }) => id === event.target.value);
                setBaseVersion(category?.limitVersion ?? 0);
                setConflict(false);
                setMessage('');
                change({
                  categoryId: event.target.value,
                  cents: inputMoney(category?.limitCents ?? null),
                });
              }}
            >
              <option value="">Escolha uma categoria</option>
              {entry.categories.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </InputField>
        ) : (
          <>
            <InputField id={`${prefix}-description`} label="Descrição" error={errors.description}>
              <input
                {...props('description')}
                maxLength={200}
                onChange={(event) => change({ description: event.target.value })}
              />
            </InputField>
            <CivilDateField
              id={`${prefix}-expectedOn`}
              label="Data prevista"
              error={errors.expectedOn}
              value={draft.expectedOn}
              onChange={(event) => change({ expectedOn: event.target.value })}
            />
          </>
        )}
        <MoneyField
          id={`${prefix}-cents`}
          label={isLimit ? 'Limite em reais' : 'Valor em reais'}
          error={errors.cents}
          value={draft.cents}
          onChange={(event) => change({ cents: event.target.value })}
        />
        <InputField id={`${prefix}-reason`} label="Justificativa" error={errors.reason}>
          <input
            {...props('reason')}
            maxLength={500}
            onChange={(event) => change({ reason: event.target.value })}
          />
        </InputField>
      </fieldset>
      <div className="form-actions">
        {conflict ? (
          <Button
            type="button"
            variant="outline"
            disabled={latestVersion <= baseVersion}
            onClick={() => {
              setBaseVersion(latestVersion);
              setConflict(false);
              setMessage('');
              request.current = null;
            }}
          >
            Revisar com a versão atual
          </Button>
        ) : (
          <Button type="submit" className="min-h-12" disabled={!hydrated || pending}>
            {isLimit ? 'Salvar limite' : 'Salvar receita prevista'}
          </Button>
        )}
      </div>
      {pending && <p role="status">Salvando planejamento…</p>}
    </form>
  );
}
