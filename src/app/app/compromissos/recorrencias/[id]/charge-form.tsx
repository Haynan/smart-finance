'use client';

import { useContext, useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { MoneyField, PeriodField } from '@/components/financial-fields';
import { HiddenValues } from '@/components/privacy';
import { useHydrated } from '@/components/use-hydrated';
import { formatPeriod, parsePeriod } from '@/domain/dates/civil';
import { moneyInput } from '@/domain/purchase-fields';
import { recurrenceCents } from '@/domain/recurrences';
import { setRecurrenceCharge } from '../actions';

type Request = {
  id: string;
  period: string;
  cents: string;
  version: number;
  key: string;
  reason: string;
};
type Field = 'period' | 'money' | 'reason';
const unconfirmed = 'Resultado não confirmado. Tente novamente com estes dados.';

export function ChargeForm({
  id,
  period,
  version,
}: {
  id: string;
  period: string;
  version: number;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const hidden = useContext(HiddenValues);
  const [draft, setDraft] = useState(() => ({
    period: formatPeriod(period),
    money: '',
    reason: '',
  }));
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [message, setMessage] = useState('');
  const [receipt, setReceipt] = useState('');
  const [locked, setLocked] = useState(false);
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState<number | null>(null);
  const request = useRef<Request | null>(null);
  const base = useRef<number | null>(null);
  const savedVersion = useRef(0);
  const sending = useRef(false);
  const receiptNode = useRef<HTMLParagraphElement>(null);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (Object.keys(errors).length)
      form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [errors]);
  useEffect(() => {
    if (receipt) receiptNode.current?.focus();
  }, [receipt]);

  function change(field: Field, value: string) {
    base.current ??= Math.max(version, savedVersion.current);
    request.current = null;
    setDraft((previous) => ({ ...previous, [field]: value }));
    setReceipt('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hydrated || hidden || sending.current || conflict) return;
    let selected = '';
    try {
      selected = parsePeriod(draft.period);
    } catch {
      // The field reports the invalid month below.
    }
    const amount = moneyInput.pipe(recurrenceCents).safeParse(draft.money);
    const reason = draft.reason.trim();
    const issues: typeof errors = {};
    if (!selected) issues.period = 'Informe a competência no formato MM/aaaa.';
    if (!amount.success) issues.money = 'Informe o valor da cobrança em reais, maior que zero.';
    if (reason.length < 3 || reason.length > 500)
      issues.reason = 'Informe uma justificativa de 3 a 500 caracteres.';
    setErrors(issues);
    setMessage('');
    setReceipt('');
    if (Object.keys(issues).length || !amount.success) return;

    request.current ??= {
      id,
      period: `${selected}-01`,
      cents: amount.data,
      version: base.current ?? Math.max(version, savedVersion.current),
      key: crypto.randomUUID(),
      reason,
    };
    sending.current = true;
    setPending(true);
    try {
      const result = await setRecurrenceCharge(request.current);
      if (result.ok) {
        savedVersion.current = result.version;
        base.current = null;
        request.current = null;
        setDraft((previous) => ({ ...previous, money: '', reason: '' }));
        setReceipt('Cobrança registrada.');
        setLocked(false);
        router.refresh();
        return;
      }
      setConflict(result.code === 'VERSION_CONFLICT' ? request.current.version : null);
      setLocked(result.code === 'PROVIDER_UNAVAILABLE');
      setMessage(result.code === 'PROVIDER_UNAVAILABLE' ? unconfirmed : result.message);
      if (result.code === 'VERSION_CONFLICT') router.refresh();
    } catch {
      setLocked(true);
      setMessage(unconfirmed);
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  if (hidden)
    return (
      <p role="status">Mostre os valores para editar a cobrança. Seu rascunho foi preservado.</p>
    );
  return (
    <form ref={form} className="form-fields max-w-xl" method="post" noValidate onSubmit={submit}>
      {message && <p role="alert">{message}</p>}
      {receipt && (
        <p ref={receiptNode} role="status" tabIndex={-1}>
          {receipt}
        </p>
      )}
      <fieldset className="form-fields" disabled={!hydrated || pending || locked}>
        <PeriodField
          id="charge-period"
          label="Competência da cobrança"
          value={draft.period}
          error={errors.period}
          onChange={(event) => change('period', event.target.value)}
        />
        <MoneyField
          id="charge-amount"
          label="Valor da cobrança"
          value={draft.money}
          error={errors.money}
          onChange={(event) => change('money', event.target.value)}
        />
        <div className="field">
          <label htmlFor="charge-reason">Justificativa</label>
          <input
            id="charge-reason"
            value={draft.reason}
            onChange={(event) => change('reason', event.target.value)}
            maxLength={500}
            aria-invalid={!!errors.reason}
            aria-describedby={errors.reason ? 'charge-reason-error' : undefined}
          />
          {errors.reason && (
            <p id="charge-reason-error" role="alert">
              {errors.reason}
            </p>
          )}
        </div>
      </fieldset>
      <p className="text-sm text-muted-foreground">
        O valor se aplica apenas à competência informada. A estimativa por ocorrência permanece
        separada.
      </p>
      <div className="form-actions">
        {conflict ? (
          <Button
            type="button"
            variant="outline"
            disabled={version <= conflict}
            onClick={() => {
              base.current = version;
              request.current = null;
              setConflict(null);
              setMessage('');
            }}
          >
            Revisar com a versão atual
          </Button>
        ) : (
          <Button type="submit" className="min-h-12" disabled={!hydrated || pending}>
            Registrar cobrança
          </Button>
        )}
      </div>
      {pending && <p role="status">Salvando cobrança…</p>}
    </form>
  );
}
