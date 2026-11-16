'use client';
import { useContext, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import type { OpeningBalance } from '@/domain/money/opening';
import { reverseAllocation } from '@/domain/money/calculations';
import { reversalFields } from '@/domain/payment-fields';
import { formatCivil } from '@/domain/dates/civil';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { OpeningSummary } from '@/components/opening-summary';
import { CivilDateField, MoneyValue } from '@/components/financial-fields';
import { HiddenValues } from '@/components/privacy';
import { acceptOpening, reverseOpening } from './actions';

export function OpeningDecision({
  entry,
  names,
  mode,
}: {
  entry: OpeningBalance;
  names: [string, string];
  mode: 'ACCEPT' | 'REVERSE';
}) {
  const router = useRouter();
  const hidden = useContext(HiddenValues);
  const [key] = useState(() => crypto.randomUUID());
  const sending = useRef(false);
  const [review, setReview] = useState<z.output<typeof reversalFields> | null>(null);
  const accept = mode === 'ACCEPT';
  const form = useForm<z.input<typeof reversalFields>, unknown, z.output<typeof reversalFields>>({
    resolver: zodResolver(reversalFields),
    defaultValues: { date: formatCivil(entry.postingDate), reason: '' },
  });
  const errors = form.formState.errors;
  const inverse =
    entry.status === 'CONFIRMED'
      ? reverseAllocation([BigInt(entry.credits[0]), BigInt(entry.credits[1])]).map(String)
      : ['0', '0'];
  return (
    <section className="section-group stack">
      <h4>
        {accept
          ? 'Aceitar saldo inicial'
          : entry.status === 'PENDING'
            ? 'Cancelar proposta de saldo inicial'
            : 'Reverter saldo inicial'}
      </h4>
      {hidden && <p>Mostre os valores para revisar o acordo.</p>}
      <form
        className="form-panel"
        method="post"
        noValidate
        hidden={hidden}
        inert={hidden}
        onSubmit={(event) => event.preventDefault()}
      >
        <fieldset className="form-fields purchase-editor" disabled={!form.formState.isReady}>
          {!accept && (
            <CivilDateField
              id={`opening-${mode}-date`}
              label="Data da reversão do saldo inicial"
              {...form.register('date')}
              error={errors.date?.message}
            />
          )}
          <div className="field">
            <label htmlFor={`opening-${mode}-reason`}>
              {accept ? 'Motivo do aceite' : 'Motivo da reversão do saldo inicial'}
            </label>
            <input
              id={`opening-${mode}-reason`}
              maxLength={500}
              {...form.register('reason')}
              aria-invalid={!!errors.reason}
              aria-describedby={`opening-${mode}-error`}
            />
            <p id={`opening-${mode}-error`} role={errors.reason ? 'alert' : undefined}>
              {errors.reason?.message}
            </p>
          </div>
          <FinancialConfirmation
            triggerLabel={
              accept ? 'Revisar aceite do saldo inicial' : 'Revisar reversão do saldo inicial'
            }
            title={accept ? 'Aceitar saldo inicial' : 'Reverter saldo inicial'}
            beforeOpen={async () => {
              if (!(await form.trigger(undefined, { shouldFocus: true }))) return false;
              setReview(reversalFields.parse(form.getValues()));
              return true;
            }}
            onConfirm={async () => {
              if (sending.current || !review)
                return { ok: false, message: 'Revise o acordo antes de confirmar.' };
              sending.current = true;
              try {
                const input = { id: entry.id, version: entry.version, key, ...review };
                const result = accept ? await acceptOpening(input) : await reverseOpening(input);
                if (result.ok) router.refresh();
                return result;
              } catch {
                return {
                  ok: false,
                  message:
                    'Resultado não confirmado. Tente novamente com estes dados; confira o histórico antes de outra alteração.',
                };
              } finally {
                sending.current = false;
              }
            }}
          >
            <OpeningSummary
              value={entry}
              names={names}
              status={accept ? 'CONFIRMED' : entry.status}
            />
            {!accept && (
              <>
                <p>
                  A reversão preserva o acordo e anula somente seu efeito confirmado. Proposta sem
                  aceite não gerou crédito.
                </p>
                <dl className="purchase-totals summary-grid">
                  {inverse.map((cents, index) => (
                    <div key={index}>
                      <dt>Variação no crédito confirmado de {names[index]}</dt>
                      <dd>
                        <MoneyValue cents={cents} />
                      </dd>
                    </div>
                  ))}
                </dl>
              </>
            )}
          </FinancialConfirmation>
        </fieldset>
      </form>
    </section>
  );
}
