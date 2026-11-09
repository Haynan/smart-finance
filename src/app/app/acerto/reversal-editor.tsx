'use client';
import { useContext, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import { reversalFields } from '@/domain/payment-fields';
import { reverseAllocation } from '@/domain/money/calculations';
import { formatCivil } from '@/domain/dates/civil';
import type { PaymentBreakdown } from '@/domain/money/payments';
import { MoneyValue, CivilDateField } from '@/components/financial-fields';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { HiddenValues } from '@/components/privacy';
import { visibilityHref } from '@/domain/navigation';
import { reversePayment } from './actions';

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
  const [review, setReview] = useState<z.output<typeof reversalFields> | null>(null);
  const form = useForm<z.input<typeof reversalFields>, unknown, z.output<typeof reversalFields>>({
    resolver: zodResolver(reversalFields),
    defaultValues: { date: formatCivil(value.date), reason: '' },
  });
  const inverse = reverseAllocation([BigInt(value.credits[0]), BigInt(value.credits[1])]).map(
    String,
  );
  const errors = form.formState.errors;
  return (
    <section>
      <h3>{provisional ? 'Cancelar relato provisório' : 'Reverter conciliação'}</h3>
      {hidden && <p>Mostre os valores para revisar a reversão.</p>}
      <form
        method="post"
        noValidate
        hidden={hidden}
        inert={hidden}
        onSubmit={(event) => event.preventDefault()}
      >
        <fieldset className="form-fields purchase-editor" disabled={!form.formState.isReady}>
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
              if (!(await form.trigger(undefined, { shouldFocus: true }))) return false;
              setReview(reversalFields.parse(form.getValues()));
              return true;
            }}
            onConfirm={async () => {
              if (sending.current || !review)
                return { ok: false, message: 'Revise a reversão antes de confirmar.' };
              sending.current = true;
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
              }
            }}
          >
            <p>A reversão preserva o movimento de caixa e os registros originais.</p>
            <p>
              {provisional
                ? 'Retira somente o efeito provisório.'
                : 'Anula estes créditos pelo snapshot original, sem consultar a renda atual.'}
            </p>
            <dl className="purchase-totals">
              {inverse.map((cents, index) => (
                <div key={index}>
                  <dt>
                    Variação no crédito {provisional ? 'provisório ' : ''}de {names[index]}
                  </dt>
                  <dd>
                    <MoneyValue cents={cents} />
                  </dd>
                </div>
              ))}
            </dl>
          </FinancialConfirmation>
        </fieldset>
      </form>
    </section>
  );
}
