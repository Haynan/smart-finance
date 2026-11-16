'use client';
import { useContext, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import { openingFields } from '@/domain/opening-fields';
import { openingCredits, openingPayloadSchema } from '@/domain/money/opening';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { OpeningSummary } from '@/components/opening-summary';
import { CivilDateField, MoneyField } from '@/components/financial-fields';
import { HiddenValues } from '@/components/privacy';
import { proposeOpening } from './actions';

export function OpeningProposal({ names }: { names: [string, string] }) {
  const router = useRouter();
  const hidden = useContext(HiddenValues);
  const [key] = useState(() => crypto.randomUUID());
  const sending = useRef(false);
  const [review, setReview] = useState<{
    payload: z.infer<typeof openingPayloadSchema>;
    reason: string;
  } | null>(null);
  const form = useForm<z.input<typeof openingFields>, unknown, z.output<typeof openingFields>>({
    resolver: zodResolver(openingFields),
    defaultValues: { amount: '', creditor: '', date: '', reason: '' },
  });
  const errors = form.formState.errors;
  return (
    <section className="section-group stack">
      <h3>Saldo inicial não definido</h3>
      <p>
        Informe somente o saldo anterior entre os integrantes ainda não representado pelos
        pagamentos deste aplicativo. Ausência de acordo não significa saldo zero.
      </p>
      {hidden && <p>Mostre os valores para propor o saldo inicial.</p>}
      <form
        className="form-panel"
        method="post"
        noValidate
        hidden={hidden}
        inert={hidden}
        onSubmit={(event) => event.preventDefault()}
      >
        <fieldset className="form-fields purchase-editor" disabled={!form.formState.isReady}>
          <CivilDateField
            id="opening-date"
            label="Data do saldo inicial"
            {...form.register('date')}
            error={errors.date?.message}
          />
          <MoneyField
            id="opening-amount"
            label="Valor do saldo inicial"
            {...form.register('amount')}
            error={errors.amount?.message}
          />
          <div className="field">
            <label htmlFor="opening-creditor">Quem tem a receber</label>
            <select
              id="opening-creditor"
              {...form.register('creditor')}
              aria-invalid={!!errors.creditor}
              aria-describedby="opening-creditor-error"
            >
              <option value="">Escolha explicitamente</option>
              <option value="a">{names[0]}</option>
              <option value="b">{names[1]}</option>
              <option value="none">Não há saldo anterior (zero)</option>
            </select>
            <p id="opening-creditor-error" role={errors.creditor ? 'alert' : undefined}>
              {errors.creditor?.message}
            </p>
          </div>
          <div className="field">
            <label htmlFor="opening-reason">Motivo do saldo inicial</label>
            <input
              id="opening-reason"
              maxLength={500}
              {...form.register('reason')}
              aria-invalid={!!errors.reason}
              aria-describedby="opening-reason-error"
            />
            <p id="opening-reason-error" role={errors.reason ? 'alert' : undefined}>
              {errors.reason?.message}
            </p>
          </div>
          <FinancialConfirmation
            triggerLabel="Revisar saldo inicial"
            title="Propor saldo inicial"
            beforeOpen={async () => {
              if (!(await form.trigger(undefined, { shouldFocus: true }))) return false;
              const fields = openingFields.parse(form.getValues());
              setReview({
                payload: {
                  date: fields.date,
                  credits: openingCredits(fields.amount, fields.creditor),
                },
                reason: fields.reason,
              });
              return true;
            }}
            onConfirm={async () => {
              if (sending.current || !review)
                return { ok: false, message: 'Revise a proposta antes de confirmar.' };
              sending.current = true;
              try {
                const result = await proposeOpening({ ...review, key });
                if (result.ok) router.refresh();
                return result;
              } catch {
                return {
                  ok: false,
                  message:
                    'Resultado não confirmado. Tente novamente com estes dados; confira o histórico antes de outra proposta.',
                };
              } finally {
                sending.current = false;
              }
            }}
          >
            {review && (
              <OpeningSummary value={review.payload} names={names} status="PENDING" preview />
            )}
          </FinancialConfirmation>
        </fieldset>
      </form>
    </section>
  );
}
