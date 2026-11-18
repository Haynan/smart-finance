'use client';
import { useContext, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import { manualFields } from '@/domain/manual-fields';
import { manualEntrySchema, validateManualEntry } from '@/domain/manual-entry';
import type { ObligationApproval } from '@/domain/money/responsibility';
import type { ManualCatalog } from '@/server/manual-catalog';
import { MoneyField, CivilDateField } from '@/components/financial-fields';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { HiddenValues } from '@/components/privacy';
import { visibilityHref } from '@/domain/navigation';
import { ManualSummary, economicLabels } from '@/components/manual-summary';
import { PurchaseSummary } from '@/components/purchase-summary';
import { recordManualEntry } from '../../contas/actions';

export function ManualEditor({
  catalog,
  shell,
  obligation,
}: {
  catalog: ManualCatalog;
  shell: string;
  obligation: { id: string; approval: ObligationApproval; accountId?: string } | null;
}) {
  const router = useRouter();
  const hidden = useContext(HiddenValues);
  const [key] = useState(() => crypto.randomUUID());
  const [error, setError] = useState('');
  const sending = useRef(false);
  const [review, setReview] = useState<{
    payload: z.infer<typeof manualEntrySchema>;
    reason: string;
  } | null>(null);
  const form = useForm<z.input<typeof manualFields>, unknown, z.output<typeof manualFields>>({
    resolver: zodResolver(manualFields),
    defaultValues: {
      accountId: obligation?.accountId ?? '',
      date: '',
      cents: '',
      description: '',
      direction: 'OUT',
      economicType: 'UNCLASSIFIED',
      payerId: '',
      operatorId: '',
      categoryId: '',
      obligationId: obligation?.id ?? '',
      reason: '',
    },
  });
  const selected = useWatch({ control: form.control, name: 'accountId' });
  const card = catalog.accounts.find((a) => a.id === selected)?.type === 'CREDIT_CARD';
  const errors = form.formState.errors;
  const names = obligation?.approval.members.map(
    (id) => catalog.members.find((m) => m.id === id)?.name ?? 'Integrante não disponível',
  ) as [string, string] | undefined;
  return (
    <>
      <details className="disclosure">
        <summary>Como funciona</summary>
        <p>
          Informe o tipo econômico; o sistema não deduz renda, consumo ou acerto pela descrição.
        </p>
      </details>
      {obligation && (
        <p>Compra vinculada: {obligation.approval.description}. Vincular não cria outra despesa.</p>
      )}
      {hidden && (
        <p role="status">Mostre os valores para editar. Os campos permanecem preservados.</p>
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
        <fieldset className="form-fields" disabled={!form.formState.isReady}>
          <input type="hidden" {...form.register('obligationId')} />
          <div className="field">
            <label htmlFor="manual-account">Conta do movimento</label>
            <select
              id="manual-account"
              {...form.register('accountId', { onChange: () => form.setValue('payerId', '') })}
              aria-invalid={!!errors.accountId}
              aria-describedby="manual-account-error"
            >
              <option value="">Escolha a conta</option>
              {catalog.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <p id="manual-account-error" role={errors.accountId ? 'alert' : undefined}>
              {errors.accountId && 'Escolha uma conta disponível.'}
            </p>
          </div>
          <div className="field">
            <label htmlFor="manual-description">Descrição do movimento</label>
            <input
              id="manual-description"
              maxLength={200}
              {...form.register('description')}
              aria-invalid={!!errors.description}
              aria-describedby="manual-description-error"
            />
            <p id="manual-description-error" role={errors.description ? 'alert' : undefined}>
              {errors.description?.message}
            </p>
          </div>
          <CivilDateField
            id="manual-date"
            label="Data do movimento"
            {...form.register('date')}
            error={errors.date?.message}
          />
          <MoneyField
            id="manual-cents"
            label="Valor em reais"
            {...form.register('cents')}
            error={errors.cents?.message}
          />
          <div className="field">
            <label htmlFor="manual-direction">Direção do movimento</label>
            <select id="manual-direction" {...form.register('direction')}>
              <option value="OUT">Saída</option>
              <option value="IN">Entrada</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="manual-type">Tipo econômico</label>
            <select id="manual-type" {...form.register('economicType')}>
              {Object.entries(economicLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="manual-payer">Pagador da saída</label>
            <select id="manual-payer" disabled={card} {...form.register('payerId')}>
              <option value="">{card ? 'Cartão não confirma desembolso' : 'Não informado'}</option>
              {!card &&
                catalog.members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
            </select>
            <p>
              Saídas de banco/espécie exigem pagador explícito para despesas, encargos, faturas,
              principal e acertos. Titularidade não substitui pagador.
            </p>
          </div>
          <div className="field">
            <label htmlFor="manual-operator">Responsável operacional</label>
            <select id="manual-operator" {...form.register('operatorId')}>
              <option value="">Não informado</option>
              {catalog.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="manual-category">Categoria</label>
            <select id="manual-category" {...form.register('categoryId')}>
              <option value="">Sem categoria / revisar</option>
              {catalog.categories
                .filter((c) => !c.archived)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="manual-reason">Motivo do registro</label>
            <input
              id="manual-reason"
              maxLength={500}
              {...form.register('reason')}
              aria-invalid={!!errors.reason}
              aria-describedby="manual-reason-error"
            />
            <p id="manual-reason-error" role={errors.reason ? 'alert' : undefined}>
              {errors.reason?.message}
            </p>
          </div>
          <FinancialConfirmation
            triggerLabel="Revisar movimento"
            title="Confirmar registro do movimento"
            beforeOpen={async () => {
              if (!(await form.trigger(undefined, { shouldFocus: true }))) return false;
              setError('');
              try {
                const values = manualFields.parse(form.getValues());
                const account = catalog.accounts.find((a) => a.id === values.accountId);
                if (!account) throw new RangeError('Escolha uma conta disponível.');
                const payload = validateManualEntry(
                  values,
                  account,
                  catalog.categories.find((c) => c.id === values.categoryId) ?? null,
                  [catalog.members[0].id, catalog.members[1].id],
                );
                if (obligation && BigInt(payload.cents) > BigInt(obligation.approval.total))
                  throw new RangeError('O vínculo não pode exceder o total da compra.');
                setReview({ payload, reason: values.reason });
                return true;
              } catch (cause) {
                setError(
                  cause instanceof RangeError ? cause.message : 'Revise os campos do movimento.',
                );
                return false;
              }
            }}
            onConfirm={async () => {
              if (sending.current || !review)
                return { ok: false, message: 'Revise o movimento antes de confirmar.' };
              sending.current = true;
              try {
                const result = await recordManualEntry({ ...review, key });
                if (result.ok)
                  router.push(
                    visibilityHref(`/app/lancamentos/${result.data.id}?${shell}`, hidden),
                  );
                return result;
              } catch {
                return {
                  ok: false,
                  message:
                    'Resultado não confirmado. Tente novamente com estes dados; confira o histórico antes de iniciar outro registro.',
                };
              } finally {
                sending.current = false;
              }
            }}
          >
            {review && <ManualSummary entry={review.payload} catalog={catalog} />}
            {obligation && names && (
              <>
                <h3>Responsabilidade financeira aprovada</h3>
                <PurchaseSummary approval={obligation.approval} names={names} />
              </>
            )}
          </FinancialConfirmation>
        </fieldset>
      </form>
    </>
  );
}
