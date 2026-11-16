'use client';
import { useContext, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import { paymentFields } from '@/domain/payment-fields';
import { paymentPayloadSchema, type PaymentPreview } from '@/domain/money/payments';
import { formatCivil } from '@/domain/dates/civil';
import { formatBRL } from '@/domain/money/format';
import { CivilDateField, MoneyField } from '@/components/financial-fields';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { PaymentSummary } from '@/components/payment-summary';
import { HiddenValues } from '@/components/privacy';
import { visibilityHref } from '@/domain/navigation';
import { previewPayment, recordPayment } from './actions';

export function PaymentEditor({
  transactionId,
  amount,
  date,
  accountType,
  initial,
  names,
  shell,
}: {
  transactionId: string;
  amount: string;
  date: string;
  accountType: 'BANK' | 'CASH';
  initial: [string, string];
  names: [string, string];
  shell: string;
}) {
  const router = useRouter();
  const hidden = useContext(HiddenValues);
  const [key] = useState(() => crypto.randomUUID());
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const sending = useRef(false);
  const [review, setReview] = useState<{
    payload: z.infer<typeof paymentPayloadSchema>;
    preview: PaymentPreview;
    reason: string;
  } | null>(null);
  const form = useForm<z.input<typeof paymentFields>, unknown, z.output<typeof paymentFields>>({
    resolver: zodResolver(paymentFields),
    defaultValues: {
      date: formatCivil(date),
      contributions: initial.map((value) => formatBRL(value).replace(/^R\$\s*/, '')) as [
        string,
        string,
      ],
      expectedAmount: amount,
      reason: '',
    },
  });
  const errors = form.formState.errors;
  return (
    <section className="section-group stack">
      <h3>
        {accountType === 'CASH'
          ? 'Confirmar pagamento em espécie'
          : 'Informar pagamento provisório'}
      </h3>
      <p>
        {accountType === 'BANK'
          ? 'Banco informado permanece provisório até evidência bancária.'
          : 'Confirme apenas o desembolso efetivo em espécie, com justificativa.'}
      </p>
      <p>
        Confira a contribuição própria de cada integrante. Titularidade e pagador relatado não
        substituem essa confirmação.
      </p>
      {hidden && (
        <p role="status">
          Mostre os valores para revisar o pagamento. Os campos foram preservados.
        </p>
      )}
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
          <input type="hidden" {...form.register('expectedAmount')} />
          <CivilDateField
            id="payment-date"
            label="Data do lançamento no acerto"
            {...form.register('date')}
            error={errors.date?.message}
          />
          {([0, 1] as const).map((index) => (
            <MoneyField
              key={index}
              id={`payment-contribution-${index}`}
              label={`Contribuição de ${names[index]}`}
              {...form.register(`contributions.${index}`)}
              error={errors.contributions?.[index]?.message}
            />
          ))}
          <div className="field">
            <label htmlFor="payment-reason">Motivo do pagamento</label>
            <input
              id="payment-reason"
              maxLength={500}
              {...form.register('reason')}
              aria-invalid={!!errors.reason}
              aria-describedby="payment-reason-error"
            />
            <p id="payment-reason-error" role={errors.reason ? 'alert' : undefined}>
              {errors.reason?.message}
            </p>
          </div>
          <FinancialConfirmation
            triggerLabel="Revisar pagamento"
            title={
              accountType === 'CASH'
                ? 'Confirmar pagamento em espécie'
                : 'Registrar pagamento provisório'
            }
            beforeOpen={async () => {
              if (sending.current || !(await form.trigger(undefined, { shouldFocus: true })))
                return false;
              sending.current = true;
              setPending(true);
              setError('');
              try {
                const values = paymentFields.parse(form.getValues());
                const payload = paymentPayloadSchema.parse({
                  transactionId,
                  date: values.date,
                  contributions: values.contributions,
                  confirmed: accountType === 'CASH',
                });
                const result = await previewPayment(payload);
                if (!result.ok) {
                  setError(result.message);
                  return false;
                }
                setReview({ payload, preview: result.data, reason: values.reason });
                return true;
              } catch {
                setError('Não foi possível revisar o pagamento. Seus campos foram preservados.');
                return false;
              } finally {
                sending.current = false;
                setPending(false);
              }
            }}
            onConfirm={async () => {
              if (sending.current || !review)
                return { ok: false, message: 'Revise o pagamento antes de confirmar.' };
              sending.current = true;
              setPending(true);
              try {
                const result = await recordPayment({ ...review, key });
                if (result.ok)
                  router.push(
                    visibilityHref(`/app/acerto/pagamentos/${result.data.id}?${shell}`, hidden),
                  );
                return result;
              } catch {
                return {
                  ok: false,
                  message:
                    'Resultado não confirmado. Tente novamente com estes dados; confira o histórico antes de iniciar outro pagamento.',
                };
              } finally {
                sending.current = false;
                setPending(false);
              }
            }}
          >
            {review && (
              <PaymentSummary
                value={review.preview}
                names={names}
                status={review.preview.confirmed ? 'CONFIRMED' : 'PROVISIONAL'}
                preview
              />
            )}
          </FinancialConfirmation>
        </fieldset>
      </form>
    </section>
  );
}
