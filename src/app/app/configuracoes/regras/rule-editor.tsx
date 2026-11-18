'use client';
import { useContext, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm, useWatch, type FieldPath } from 'react-hook-form';
import { z } from 'zod';
import {
  rulePayloadSchema,
  type RulePayload,
  type RuleRecord,
} from '@/domain/classification-rules';
import type { ManualCatalog } from '@/server/manual-catalog';
import { purchaseFields } from '@/domain/purchase-fields';
import { parseBRL, formatBRL } from '@/domain/money/format';
import { visibilityHref } from '@/domain/navigation';
import { MoneyField } from '@/components/financial-fields';
import { economicLabels } from '@/components/manual-summary';
import { responsibilityLabels } from '@/components/purchase-summary';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { HiddenValues } from '@/components/privacy';
import { useHydrated } from '@/components/use-hydrated';
import { RuleSummary } from './rule-summary';
import { saveRule } from './actions';
export type RuleContext = {
  transactionId: string;
  counterpartyEligible: boolean;
  description?: string;
  accountId?: string;
};
type Fields = {
  name: string;
  priority: string;
  criteriaDescription: string;
  accountId: string;
  sameCounterparty: boolean;
  minAmount: string;
  maxAmount: string;
  economicType: string;
  categoryId: string;
  operatorId: string;
  automatic: boolean;
  dateBasisConfirmed: boolean;
  reason: string;
  policy: z.input<typeof purchaseFields>['components'][number]['policy'];
};
const amountInput = (value: string | null) =>
  value === null ? '' : formatBRL(value).replace(/^R\$\s*/, '');
export function RuleEditor({
  catalog,
  initial,
  context,
  shell,
}: {
  catalog: ManualCatalog;
  initial?: RuleRecord;
  context?: RuleContext;
  shell: string;
}) {
  const router = useRouter(),
    hidden = useContext(HiddenValues);
  const hydrated = useHydrated();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [conflict, setConflict] = useState(false),
    [notice, setNotice] = useState('');
  const [base, setBase] = useState(initial),
    [originContext] = useState(context),
    [counterpartyId] = useState(
      initial?.criteria.counterpartyTransactionId ??
        (context?.counterpartyEligible ? context.transactionId : null),
    );
  const sending = useRef(false),
    keys = useRef(new Map<string, string>());
  const [review, setReview] = useState<{
    id: string | null;
    version: number;
    payload: RulePayload;
    reason: string;
  } | null>(null);
  const policyBase = base?.classification.policy;
  const policy: Fields['policy'] =
    policyBase?.mode === 'CUSTOM_AMOUNT'
      ? { mode: policyBase.mode, amounts: policyBase.amounts.map(amountInput) as [string, string] }
      : policyBase?.mode === 'CUSTOM_PERCENT'
        ? { mode: policyBase.mode, points: policyBase.points.map(amountInput) as [string, string] }
        : (policyBase ?? { mode: 'INCOME_RATIO' });
  const form = useForm<Fields>({
    defaultValues: {
      name: base?.name ?? '',
      priority: String(base?.priority ?? 0),
      criteriaDescription:
        base?.criteria.description ??
        (originContext?.description && originContext.description.length <= 200
          ? originContext.description
          : ''),
      accountId: base?.criteria.accountId ?? originContext?.accountId ?? '',
      sameCounterparty: base?.criteria.counterpartyTransactionId != null,
      minAmount: amountInput(base?.criteria.minCents ?? null),
      maxAmount: amountInput(base?.criteria.maxCents ?? null),
      economicType: base?.classification.economicType ?? '',
      categoryId: base?.classification.categoryId ?? '',
      operatorId: base?.classification.operatorId ?? '',
      automatic: base?.mode === 'AUTO',
      dateBasisConfirmed: base?.dateBasisConfirmed ?? false,
      reason: '',
      policy,
    },
  });
  const automatic = useWatch({ control: form.control, name: 'automatic' }),
    type = useWatch({ control: form.control, name: 'economicType' }),
    policyMode = useWatch({ control: form.control, name: 'policy.mode' });
  const consumption = ['EXPENSE', 'FEE'].includes(type);
  const stale = initial && base && initial.version > base.version;
  const fieldError = (name: FieldPath<Fields>) =>
    form.getFieldState(name, form.formState).error?.message;
  const inline = (name: FieldPath<Fields>) =>
    fieldError(name) && <p role="alert">{fieldError(name)}</p>;
  function money(value: string, path: FieldPath<Fields>) {
    if (!value.trim()) return null;
    try {
      return parseBRL(value);
    } catch {
      throw new z.ZodError([
        { code: 'custom', path: [path], message: 'Informe um valor válido em reais e centavos.' },
      ]);
    }
  }
  async function preview() {
    if (sending.current) return false;
    if (conflict) {
      setError('Recarregue a base e revise a edição antes de confirmar.');
      return false;
    }
    form.clearErrors();
    setError('');
    setNotice('');
    try {
      const values = form.getValues();
      if (!/^(0|[1-9]\d{0,6})$/.test(values.priority) || Number(values.priority) > 1_000_000)
        throw new z.ZodError([
          {
            code: 'custom',
            path: ['priority'],
            message: 'Informe prioridade inteira entre 0 e 1.000.000.',
          },
        ]);
      const reason = purchaseFields.shape.reason.parse(values.reason);
      const parsedPolicy = consumption
        ? z
            .object({ policy: purchaseFields.shape.components.element.shape.policy })
            .parse({ policy: values.policy }).policy
        : null;
      const payload = rulePayloadSchema.parse({
        name: values.name,
        priority: Number(values.priority),
        mode: values.automatic ? 'AUTO' : 'SUGGESTION',
        dateBasisConfirmed: values.dateBasisConfirmed,
        criteria: {
          description: values.criteriaDescription.trim() || null,
          accountId: values.accountId || null,
          counterpartyTransactionId: values.sameCounterparty ? counterpartyId : null,
          minCents: money(values.minAmount, 'minAmount'),
          maxCents: money(values.maxAmount, 'maxAmount'),
        },
        classification: {
          economicType: values.economicType,
          categoryId: values.categoryId || null,
          operatorId: values.operatorId || null,
          policy: parsedPolicy,
        },
      });
      setReview({ id: base?.id ?? null, version: base?.version ?? 0, payload, reason });
      return true;
    } catch (failure) {
      if (failure instanceof z.ZodError) {
        const issue = failure.issues[0];
        const paths: Record<string, FieldPath<Fields>> = {
          criteria: 'criteriaDescription',
          'criteria.description': 'criteriaDescription',
          'criteria.minCents': 'minAmount',
          'criteria.maxCents': 'maxAmount',
          'classification.economicType': 'economicType',
          'classification.policy': 'policy.mode',
        };
        const key = issue.path.join('.');
        const path = paths[key] ?? ((key || 'reason') as FieldPath<Fields>);
        form.setError(path, { message: issue.message });
        form.setFocus(path);
      } else setError('Revise os campos da regra. Seus dados foram preservados.');
      return false;
    }
  }
  return (
    <section className="section-group stack">
      <details className="disclosure">
        <summary>Como funciona</summary>
        <p>
          Sugestões preservam sua decisão. Automação é opcional, somente para novos registros
          elegíveis; nenhum modo confirma pagamento.
        </p>
        <p>O maior número vence. Regras com a mesma prioridade exigem revisão em caso de empate.</p>
        <p>Todos os critérios devem corresponder.</p>
        <p>
          Texto literal normalizado; não é uma expressão de busca. Informe ao menos um critério.
        </p>
        {!counterpartyId && (
          <p>
            Critério de contraparte disponível ao criar uma regra a partir de um lançamento com
            identificação na origem.
          </p>
        )}
      </details>
      {originContext?.description && (
        <p className="[overflow-wrap:anywhere]">Origem: {originContext.description}.</p>
      )}
      {hidden && (
        <p role="status">
          Mostre os valores para editar a regra. Seus campos permanecem preservados.
        </p>
      )}
      {(conflict || stale) && !hidden && (
        <div className="stack">
          <p role="status">
            A regra mudou em outra sessão. Sua edição e a base anterior foram preservadas.
          </p>
          <Button
            variant="outline"
            type="button"
            size="icon"
            aria-label="Recarregar base sem perder edição"
            title="Recarregar base sem perder edição"
            disabled={busy}
            onClick={() => {
              if (!initial || !base || initial.version <= base.version) {
                router.refresh();
                setNotice(
                  'Atualizando a base disponível. Seus campos foram preservados; tente recarregar a base novamente.',
                );
                return;
              }
              setBase(initial);
              setReview(null);
              setConflict(false);
              setError('');
              setNotice('Base atualizada. Sua edição foi preservada; revise novamente.');
              queueMicrotask(() => form.setFocus('name'));
            }}
          >
            <Icon name="refresh" />
          </Button>
        </div>
      )}
      {notice && !hidden && <p role="status">{notice}</p>}
      <form
        className="form-panel"
        method="post"
        noValidate
        hidden={hidden}
        inert={hidden}
        onSubmit={(event) => event.preventDefault()}
      >
        {error && <p role="alert">{error}</p>}
        <fieldset className="form-fields" disabled={!hydrated || busy}>
          <label>
            Nome da regra
            <input maxLength={100} {...form.register('name')} />
          </label>
          {inline('name')}
          <label>
            Prioridade
            <input inputMode="numeric" maxLength={7} {...form.register('priority')} />
          </label>
          {inline('priority')}
          <fieldset className="form-fields">
            <legend>Critérios</legend>
            <label>
              Descrição contém
              <input maxLength={200} {...form.register('criteriaDescription')} />
            </label>
            {inline('criteriaDescription')}
            <label>
              Conta da regra
              <select {...form.register('accountId')}>
                <option value="">Qualquer conta</option>
                {catalog.accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
              </select>
            </label>
            {counterpartyId && (
              <label>
                <input type="checkbox" {...form.register('sameCounterparty')} />
                Mesma contraparte identificada no lançamento de origem
              </label>
            )}
            <MoneyField
              id="rule-min"
              label="Valor mínimo em reais"
              {...form.register('minAmount')}
              error={fieldError('minAmount')}
            />
            <MoneyField
              id="rule-max"
              label="Valor máximo em reais"
              {...form.register('maxAmount')}
              error={fieldError('maxAmount')}
            />
          </fieldset>
          <fieldset className="form-fields">
            <legend>Classificação</legend>
            <label>
              Tipo econômico da regra
              <select {...form.register('economicType')}>
                <option value="">Escolha o tipo</option>
                {Object.entries(economicLabels)
                  .filter(([value]) => value !== 'UNCLASSIFIED')
                  .map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
              </select>
            </label>
            {inline('economicType')}
            <label>
              Categoria da regra
              <select {...form.register('categoryId')}>
                <option value="">Sem categoria / revisar</option>
                {catalog.categories
                  .filter(
                    (category) =>
                      !category.archived || category.id === form.getValues('categoryId'),
                  )
                  .map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                      {category.archived ? ' (arquivada)' : ''}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Responsável operacional da regra
              <select {...form.register('operatorId')}>
                <option value="">Não informado</option>
                {catalog.members.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}
                  </option>
                ))}
              </select>
            </label>
            {consumption && (
              <>
                <label>
                  Responsabilidade da regra
                  <select {...form.register('policy.mode')}>
                    {Object.entries(responsibilityLabels).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                {inline('policy.mode')}
                {policyMode === 'CUSTOM_PERCENT' &&
                  ([0, 1] as const).map((member) => (
                    <label key={member}>
                      Percentual de {catalog.members[member].name}
                      <input
                        inputMode="decimal"
                        maxLength={6}
                        {...form.register(`policy.points.${member}`)}
                      />
                      {inline(`policy.points.${member}`)}
                    </label>
                  ))}
                {policyMode === 'CUSTOM_AMOUNT' &&
                  ([0, 1] as const).map((member) => (
                    <MoneyField
                      key={member}
                      id={`rule-amount-${member}`}
                      label={`Valor de ${catalog.members[member].name}`}
                      {...form.register(`policy.amounts.${member}`)}
                      error={fieldError(`policy.amounts.${member}`)}
                    />
                  ))}
                <p>
                  Valores personalizados precisam fechar o valor de cada movimento; percentuais
                  somam 100%. O rateio será conferido na aplicação.
                </p>
              </>
            )}
          </fieldset>
          <label>
            <input type="checkbox" {...form.register('automatic')} />
            Classificar automaticamente novos registros
          </label>
          <p>
            {automatic
              ? 'Automação habilitada apenas para classificação de novos registros elegíveis.'
              : 'Modo padrão: sugerir, aguardando sua revisão.'}{' '}
            Criar, editar ou reativar a regra não altera lançamentos existentes.
          </p>
          {consumption && automatic && (
            <>
              <label>
                <input type="checkbox" {...form.register('dateBasisConfirmed')} />
                Confirmo competência pelo mês do movimento e vencimento pela data do movimento
              </label>
              {inline('dateBasisConfirmed')}
            </>
          )}
          <label>
            Motivo da regra
            <input maxLength={500} {...form.register('reason')} />
          </label>
          {inline('reason')}
          <FinancialConfirmation
            key={`${base?.id ?? 'new'}:${base?.version ?? 0}`}
            triggerLabel="Revisar regra"
            title="Confirmar regra de classificação"
            beforeOpen={preview}
            onConfirm={async () => {
              if (sending.current || !review || conflict)
                return { ok: false, message: 'Revise os dados antes de confirmar.' };
              sending.current = true;
              setBusy(true);
              const identity = JSON.stringify(review),
                key = keys.current.get(identity) ?? crypto.randomUUID();
              keys.current.set(identity, key);
              try {
                const result = await saveRule({
                  id: review.id,
                  payload: review.payload,
                  version: review.version,
                  key,
                  reason: review.reason,
                });
                if (result.ok)
                  router.push(
                    visibilityHref(`/app/configuracoes/regras/${result.data.id}?${shell}`, hidden),
                  );
                else if (result.code === 'VERSION_CONFLICT') {
                  setConflict(true);
                  router.refresh();
                }
                return result;
              } catch {
                return {
                  ok: false,
                  message:
                    'Resultado não confirmado. Seus campos foram preservados; confira as regras antes de tentar novamente.',
                };
              } finally {
                sending.current = false;
                setBusy(false);
              }
            }}
          >
            {review && <RuleSummary rule={review.payload} catalog={catalog} />}
          </FinancialConfirmation>
        </fieldset>
      </form>
    </section>
  );
}
