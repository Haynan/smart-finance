'use client';
import { useContext, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import { reversalFields } from '@/domain/payment-fields';
import { formatCivil } from '@/domain/dates/civil';
import type { PaymentBreakdown, ReversalPreview } from '@/domain/money/payments';
import { MoneyValue, CivilDateField } from '@/components/financial-fields';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { HiddenValues } from '@/components/privacy';
import { visibilityHref } from '@/domain/navigation';
import { reversePayment, previewPaymentReversal } from './actions';

export function ReversalEditor({
  id,
  version,
  transactionId,
  value,
  names,
  shell,
  provisional,
}: {
  id: string;
  version: number;
  transactionId: string;
  value: PaymentBreakdown;
  names: [string, string];
  shell: string;
  provisional: boolean;
}) {
  const router = useRouter();
  const hidden = useContext(HiddenValues);
  const [key] = useState(() => crypto.randomUUID());
  const sending = useRef(false);
  const [review, setReview] = useState<
    (z.output<typeof reversalFields> & { preview: ReversalPreview }) | null
  >(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const form = useForm<z.input<typeof reversalFields>, unknown, z.output<typeof reversalFields>>({
    resolver: zodResolver(reversalFields),
    defaultValues: { date: formatCivil(value.date), reason: '' },
  });
  const errors = form.formState.errors;
  return (
    <section className="section-group stack">
      <h3>{provisional ? 'Cancelar relato provisório' : 'Reverter conciliação'}</h3>
      {hidden && <p>Mostre os valores para revisar a reversão.</p>}
      <form
        className="form-panel"
        method="post"
        noValidate
        hidden={hidden}
        inert={hidden}
        onSubmit={(event) => event.preventDefault()}
      >
        {error && <p role="alert">{error}</p>}
        <fieldset
          className="form-fields purchase-editor"
          disabled={!form.formState.isReady || pending}
        >
          <CivilDateField
            id="reversal-date"
            label="Data da reversão no acerto"
            {...form.register('date')}
            error={errors.date?.message}
          />
          <div className="field">
            <label htmlFor="reversal-reason">Motivo da reversão</label>
            <input
              id="reversal-reason"
              maxLength={500}
              {...form.register('reason')}
              aria-invalid={!!errors.reason}
              aria-describedby="reversal-reason-error"
            />
            <p id="reversal-reason-error" role={errors.reason ? 'alert' : undefined}>
              {errors.reason?.message}
            </p>
          </div>
          <FinancialConfirmation
            triggerLabel="Revisar reversão"
            title="Reverter conciliação do pagamento"
            beforeOpen={async () => {
              if (sending.current || !(await form.trigger(undefined, { shouldFocus: true })))
                return false;
              sending.current = true;
              setPending(true);
              setError('');
              try {
                const fields = reversalFields.parse(form.getValues());
                const result = await previewPaymentReversal({ id, version, date: fields.date });
                if (!result.ok) {
                  setError(result.message);
                  return false;
                }
                setReview({ ...fields, preview: result.data });
                return true;
              } catch {
                setError('Não foi possível revisar a reversão. Seus campos foram preservados.');
                return false;
              } finally {
                sending.current = false;
                setPending(false);
              }
            }}
            onConfirm={async () => {
              if (sending.current || !review)
                return { ok: false, message: 'Revise a reversão antes de confirmar.' };
              sending.current = true;
              setPending(true);
              try {
                const result = await reversePayment({ id, version, key, ...review });
                if (result.ok)
                  router.push(visibilityHref(`/app/lancamentos/${transactionId}?${shell}`, hidden));
                return result;
              } catch {
                return {
                  ok: false,
                  message:
                    'Resultado não confirmado. Tente novamente com estes dados; confira o histórico antes de outra reversão.',
                };
              } finally {
                sending.current = false;
                setPending(false);
              }
            }}
          >
            <p>A reversão preserva o movimento de caixa e os registros originais.</p>
            <p>
              {provisional
                ? 'Mantém o confirmado e recompõe as projeções dos pagamentos restantes.'
                : 'Anula o crédito pelo snapshot original e recompõe as projeções restantes.'}
            </p>
            {review &&
              [
                { label: 'Variação no crédito confirmado', values: review.preview.confirmedDelta },
                {
                  label: 'Variação na projeção provisória',
                  values: review.preview.provisionalDelta,
                },
              ].map(({ label, values }) => (
                <dl key={label} className="purchase-totals summary-grid">
                  {values.map((cents, index) => (
                    <div key={index}>
                      <dt>
                        {label} de {names[index]}
                      </dt>
                      <dd>
                        <MoneyValue cents={cents} />
                      </dd>
                    </div>
                  ))}
                </dl>
              ))}
          </FinancialConfirmation>
        </fieldset>
      </form>
    </section>
  );
}
