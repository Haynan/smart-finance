'use client';
import { Button } from '@/components/ui/button';
import { useContext, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useFieldArray, useForm, useWatch, type FieldPath } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import { purchaseFields } from '@/domain/purchase-fields';
import {
  purchaseSchema,
  type Purchase,
  type PurchaseApproval,
} from '@/domain/money/responsibility';
import { formatPeriod } from '@/domain/dates/civil';
import { MoneyField, CivilDateField } from '@/components/financial-fields';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { HiddenValues } from '@/components/privacy';
import { visibilityHref } from '@/domain/navigation';
import { PurchaseSummary, responsibilityLabels } from '@/components/purchase-summary';
import { previewCommitment, createCommitment } from '../actions';

type Input = z.input<typeof purchaseFields>;
const blankComponent: Input['components'][number] = {
  description: '',
  kind: 'BASE',
  cents: '',
  policy: { mode: 'INCOME_RATIO' },
};
export function PurchaseEditor({
  period,
  names,
  shell,
}: {
  period: string;
  names: [string, string];
  shell: string;
}) {
  const router = useRouter();
  const hidden = useContext(HiddenValues);
  const [key] = useState(() => crypto.randomUUID());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [review, setReview] = useState<{
    payload: Purchase;
    preview: PurchaseApproval;
    reason: string;
  } | null>(null);
  const sending = useRef(false);
  const form = useForm({
    resolver: zodResolver(purchaseFields),
    defaultValues: {
      description: '',
      period,
      dueDate: '',
      total: '',
      reason: '',
      components: [blankComponent],
    },
  });
  const { fields, append, remove } = useFieldArray({ control: form.control, name: 'components' });
  const components = useWatch({ control: form.control, name: 'components' });
  const fieldError = (name: FieldPath<Input>) =>
    form.getFieldState(name, form.formState).error?.message;
  return (
    <>
      <p>
        Competência {formatPeriod(period.slice(0, 7))}. Esta etapa registra o consumo e a
        responsabilidade, sem movimentar contas.
      </p>
      {hidden && (
        <p role="status">
          Mostre os valores para editar a compra. Seus campos permanecem preservados.
        </p>
      )}
      <form
        className="form-panel"
        method="post"
        noValidate
        onSubmit={(event) => event.preventDefault()}
        hidden={hidden}
        inert={hidden}
      >
        {error && <p role="alert">{error}</p>}
        <fieldset
          className="form-fields purchase-editor"
          disabled={!form.formState.isReady || pending}
        >
          <input type="hidden" {...form.register('period')} />
          <div className="field">
            <label htmlFor="purchase-description">Descrição da compra</label>
            <input
              id="purchase-description"
              maxLength={200}
              {...form.register('description')}
              aria-invalid={!!fieldError('description')}
              aria-describedby={
                fieldError('description') ? 'purchase-description-error' : undefined
              }
            />
            {fieldError('description') && (
              <p role="alert" id="purchase-description-error">
                {fieldError('description')}
              </p>
            )}
          </div>
          <CivilDateField
            id="purchase-due"
            label="Vencimento"
            {...form.register('dueDate')}
            error={fieldError('dueDate')}
          />
          <MoneyField
            id="purchase-total"
            label="Total em reais"
            {...form.register('total')}
            error={fieldError('total')}
          />
          {fields.map((field, index) => {
            const mode = components[index]?.policy?.mode;
            const prefix = `purchase-component-${index}`;
            return (
              <fieldset
                key={field.id}
                className="purchase-component form-fields"
                data-testid={`component-${index}`}
              >
                <legend>Componente {index + 1}</legend>
                <div className="field">
                  <label htmlFor={`${prefix}-description`}>Descrição do componente</label>
                  <input
                    id={`${prefix}-description`}
                    maxLength={200}
                    {...form.register(`components.${index}.description`)}
                    aria-invalid={!!fieldError(`components.${index}.description`)}
                    aria-describedby={
                      fieldError(`components.${index}.description`)
                        ? `${prefix}-description-error`
                        : undefined
                    }
                  />
                  {fieldError(`components.${index}.description`) && (
                    <p role="alert" id={`${prefix}-description-error`}>
                      {fieldError(`components.${index}.description`)}
                    </p>
                  )}
                </div>
                <div className="field">
                  <label htmlFor={`${prefix}-kind`}>Tipo do componente</label>
                  <select id={`${prefix}-kind`} {...form.register(`components.${index}.kind`)}>
                    <option value="BASE">Consumo</option>
                    <option value="FEE">Encargo</option>
                    <option value="DISCOUNT">Desconto</option>
                  </select>
                </div>
                <MoneyField
                  id={`${prefix}-amount`}
                  label="Valor em reais"
                  {...form.register(`components.${index}.cents`)}
                  error={fieldError(`components.${index}.cents`)}
                />
                <div className="field">
                  <label htmlFor={`${prefix}-policy`}>Responsabilidade</label>
                  <select
                    id={`${prefix}-policy`}
                    {...form.register(`components.${index}.policy.mode`)}
                  >
                    {Object.entries(responsibilityLabels).map(([value, label]) => (
                      <option key={value} value={value}>
                        {value === 'PERSONAL_A'
                          ? `Pessoal de ${names[0]}`
                          : value === 'PERSONAL_B'
                            ? `Pessoal de ${names[1]}`
                            : label}
                      </option>
                    ))}
                  </select>
                </div>
                {mode === 'CUSTOM_AMOUNT' &&
                  ([0, 1] as const).map((member) => (
                    <MoneyField
                      key={member}
                      id={`${prefix}-custom-${member}`}
                      label={`Valor de ${names[member]}`}
                      {...form.register(`components.${index}.policy.amounts.${member}`)}
                      error={fieldError(`components.${index}.policy.amounts.${member}`)}
                    />
                  ))}
                {mode === 'CUSTOM_PERCENT' &&
                  ([0, 1] as const).map((member) => {
                    const path = `components.${index}.policy.points.${member}` as const;
                    return (
                      <div className="field" key={member}>
                        <label htmlFor={`${prefix}-percent-${member}`}>
                          Percentual de {names[member]}
                        </label>
                        <input
                          id={`${prefix}-percent-${member}`}
                          inputMode="decimal"
                          maxLength={6}
                          {...form.register(path)}
                          aria-invalid={!!fieldError(path)}
                          aria-describedby={`${prefix}-percent-help-${member}`}
                        />
                        <p className="field-help" id={`${prefix}-percent-help-${member}`}>
                          Use 0 a 100, com até duas casas decimais. A soma deve ser 100.
                        </p>
                        {fieldError(path) && <p role="alert">{fieldError(path)}</p>}
                      </div>
                    );
                  })}
                {fields.length > 1 && (
                  <Button variant="outline" type="button" onClick={() => remove(index)}>
                    Remover componente {index + 1}
                  </Button>
                )}
              </fieldset>
            );
          })}
          <Button
            variant="outline"
            type="button"
            onClick={() => append({ ...blankComponent })}
            disabled={fields.length >= 100}
          >
            Adicionar componente
          </Button>
          <div className="field">
            <label htmlFor="purchase-reason">Motivo do registro</label>
            <input
              id="purchase-reason"
              maxLength={500}
              {...form.register('reason')}
              aria-invalid={!!fieldError('reason')}
              aria-describedby={fieldError('reason') ? 'purchase-reason-error' : undefined}
            />
            {fieldError('reason') && (
              <p role="alert" id="purchase-reason-error">
                {fieldError('reason')}
              </p>
            )}
          </div>
          <FinancialConfirmation
            triggerLabel="Revisar compra"
            title="Confirmar compra e responsabilidade"
            beforeOpen={async () => {
              if (sending.current) return false;
              if (!(await form.trigger(undefined, { shouldFocus: true }))) return false;
              sending.current = true;
              setPending(true);
              setError('');
              try {
                const values = purchaseFields.parse(form.getValues());
                const payload = purchaseSchema.parse(values);
                const result = await previewCommitment(payload);
                if (!result.ok) {
                  setError(result.message);
                  return false;
                }
                setReview({ payload, preview: result.data, reason: values.reason });
                return true;
              } catch {
                setError('Não foi possível revisar a compra. Seus campos foram preservados.');
                return false;
              } finally {
                sending.current = false;
                setPending(false);
              }
            }}
            onConfirm={async () => {
              if (sending.current || !review)
                return { ok: false, message: 'Revise os dados antes de confirmar.' };
              sending.current = true;
              setPending(true);
              try {
                const result = await createCommitment({ ...review, key });
                if (result.ok)
                  router.push(
                    visibilityHref(`/app/compromissos/${result.data.id}?${shell}`, hidden),
                  );
                return result;
              } catch {
                return {
                  ok: false,
                  message:
                    'Resultado não confirmado. Tente novamente com estes dados; confira o histórico antes de iniciar outra compra.',
                };
              } finally {
                sending.current = false;
                setPending(false);
              }
            }}
          >
            {review && <PurchaseSummary approval={review.preview} names={names} />}
          </FinancialConfirmation>
        </fieldset>
        {pending && <p role="status">Conferindo os dados da compra…</p>}
      </form>
    </>
  );
}
