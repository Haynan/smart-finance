'use client';

import { useContext, useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { reportOccurrencePayment } from '@/app/app/compromissos/recorrencias/actions';
import { CivilDateField, MoneyField } from '@/components/financial-fields';
import { HiddenValues } from '@/components/privacy';
import { Button } from '@/components/ui/button';
import { useHydrated } from '@/components/use-hydrated';
import { parseCivil } from '@/domain/dates/civil';
import { moneyInput } from '@/domain/purchase-fields';
import { recurrenceCents } from '@/domain/recurrences';

type Values = { paidOn: string; money: string; reason: string };
type Request = {
  id: string;
  paidOn: string;
  cents: string;
  version: number;
  key: string;
  reason: string;
};
const blank: Values = { paidOn: '', money: '', reason: '' };
const unconfirmed = 'Resultado não confirmado. Tente novamente com estes dados.';

export function PaymentReportForm({
  id,
  version,
  hasReport = false,
}: {
  id: string;
  version: number;
  hasReport?: boolean;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const hidden = useContext(HiddenValues);
  const [draft, setDraft] = useState(blank);
  const [errors, setErrors] = useState<Partial<Values>>({});
  const [message, setMessage] = useState('');
  const [receipt, setReceipt] = useState(false);
  const [locked, setLocked] = useState(false);
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState<number | null>(null);
  const base = useRef<number | null>(null);
  const lastResultVersion = useRef(0);
  const request = useRef<Request | null>(null);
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

  function change(field: keyof Values, value: string) {
    setDraft((previous) => ({ ...previous, [field]: value }));
    base.current ??= Math.max(version, lastResultVersion.current);
    request.current = null;
    setReceipt(false);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hydrated || hidden || sending.current || conflict) return;
    const issues: Partial<Values> = {};
    let paidOn = '';
    try {
      paidOn = parseCivil(draft.paidOn);
    } catch {
      issues.paidOn = 'Informe a data do pagamento no formato dd/MM/aaaa.';
    }
    const amount = moneyInput.pipe(recurrenceCents).safeParse(draft.money);
    if (!amount.success) issues.money = 'Informe o valor pago em reais, maior que zero.';
    const reason = draft.reason.trim();
    if (reason.length < 3 || reason.length > 500)
      issues.reason = 'Informe uma justificativa de 3 a 500 caracteres.';
    setErrors(issues);
    setMessage('');
    setReceipt(false);
    if (Object.keys(issues).length || !amount.success) return;
    request.current ??= {
      id,
      paidOn,
      cents: amount.data,
      version: base.current ?? Math.max(version, lastResultVersion.current),
      key: crypto.randomUUID(),
      reason,
    };
    sending.current = true;
    setPending(true);
    try {
      const result = await reportOccurrencePayment(request.current);
      if (result.ok) {
        request.current = null;
        base.current = null;
        lastResultVersion.current = result.version;
        setDraft(blank);
        setLocked(false);
        setReceipt(true);
        router.refresh();
        return;
      }
      const unknown = result.code === 'PROVIDER_UNAVAILABLE';
      setLocked(unknown);
      setMessage(unknown ? unconfirmed : result.message);
      if (result.code === 'VERSION_CONFLICT') {
        setConflict(request.current.version);
        router.refresh();
      }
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
      <p role="status">Mostre os valores para informar o pagamento. Seu rascunho foi preservado.</p>
    );
  return (
    <form ref={form} className="form-fields max-w-xl" method="post" noValidate onSubmit={submit}>
      {message && <p role="alert">{message}</p>}
      {receipt && (
        <p ref={receiptNode} role="status" tabIndex={-1}>
          Pagamento informado. Aguardando conciliação.
        </p>
      )}
      <fieldset className="form-fields" disabled={!hydrated || pending || locked}>
        <CivilDateField
          id="report-paid-on"
          label="Data do pagamento"
          value={draft.paidOn}
          onChange={(event) => change('paidOn', event.target.value)}
          error={errors.paidOn}
        />
        <MoneyField
          id="report-amount"
          label="Valor informado"
          value={draft.money}
          onChange={(event) => change('money', event.target.value)}
          error={errors.money}
        />
        <div className="field">
          <label htmlFor="report-reason">Justificativa</label>
          <input
            id="report-reason"
            value={draft.reason}
            onChange={(event) => change('reason', event.target.value)}
            maxLength={500}
            aria-invalid={!!errors.reason}
            aria-describedby={errors.reason ? 'report-reason-error' : undefined}
          />
          {errors.reason && (
            <p id="report-reason-error" role="alert">
              {errors.reason}
            </p>
          )}
        </div>
      </fieldset>
      <p className="text-sm text-muted-foreground">
        O informe fica aguardando conciliação. A quitação é registrada na confirmação do pagamento.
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
            {hasReport ? 'Atualizar informe' : 'Informar pagamento'}
          </Button>
        )}
      </div>
      {pending && <p role="status">Salvando informe…</p>}
    </form>
  );
}
