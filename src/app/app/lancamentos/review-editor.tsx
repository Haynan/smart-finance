'use client';
import { Icon } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { useContext, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useFieldArray, useForm, useWatch, type FieldPath } from 'react-hook-form';
import { z } from 'zod';
import {
  reviewPayloadSchema,
  type ReviewPayload,
  type ReviewPreview,
  type ReviewTransaction,
} from '@/domain/transaction-review';
import type { ManualCatalog } from '@/server/manual-catalog';
import { purchaseFields } from '@/domain/purchase-fields';
import { formatCivil, parsePeriod } from '@/domain/dates/civil';
import { formatBRL } from '@/domain/money/format';
import { MoneyValue, MoneyField, CivilDateField, PeriodField } from '@/components/financial-fields';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { PurchaseSummary, responsibilityLabels } from '@/components/purchase-summary';
import { economicLabels } from '@/components/manual-summary';
import { HiddenValues } from '@/components/privacy';
import { sourceLabels, reviewLabels } from './review-labels';
import { previewReview, confirmReview, reloadReviewRecords } from './review-actions';

export type ObligationOption = { id: string; version: number; description: string; cents: string };
type Fields = Omit<z.input<typeof purchaseFields>, 'total' | 'components'> & {
  economicType: string;
  categoryId: string;
  operatorId: string;
  obligationId: string;
  components: (z.input<typeof purchaseFields>['components'][number] & { categoryId: string })[];
};
const blank = {
  description: 'Consumo',
  kind: 'BASE' as const,
  cents: '',
  policy: { mode: 'INCOME_RATIO' as const },
  categoryId: '',
};

export function ReviewEditor({
  rows: initialRows,
  catalog,
  obligations = [],
  onSaved,
}: {
  rows: ReviewTransaction[];
  catalog: ManualCatalog;
  obligations?: ObligationOption[];
  onSaved?: () => void;
}) {
  const hidden = useContext(HiddenValues);
  const router = useRouter();
  const [rows, setRows] = useState(initialRows);
  const [conflict, setConflict] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [reloaded, setReloaded] = useState<ReviewTransaction[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, startTransition] = useTransition();
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const sending = useRef(false);
  const keys = useRef(new Map<string, string>());
  const [review, setReview] = useState<{
    payload: ReviewPayload;
    preview: ReviewPreview;
    reason: string;
  } | null>(null);
  const first = rows[0];
  const single = rows.length === 1;
  const form = useForm<Fields>({
    defaultValues: {
      economicType: single && first.economicType !== 'UNCLASSIFIED' ? first.economicType : '',
      categoryId: single ? (first.categoryId ?? '') : '',
      operatorId: single ? (first.operatorId ?? '') : '',
      obligationId: '',
      description: 'Despesa classificada',
      period: `${first.period.slice(5, 7)}/${first.period.slice(0, 4)}`,
      dueDate: formatCivil(first.date),
      reason: '',
      components: [{ ...blank, cents: formatBRL(first.cents).replace(/^R\$\s*/, '') }],
    },
  });
  const { fields, append, remove } = useFieldArray({ control: form.control, name: 'components' });
  const type = useWatch({ control: form.control, name: 'economicType' });
  const components = useWatch({ control: form.control, name: 'components' });
  const obligationId = useWatch({ control: form.control, name: 'obligationId' });
  const creates =
    ['EXPENSE', 'FEE'].includes(type) && rows.some((row) => !row.hasObligation) && !obligationId;
  const names: [string, string] = [catalog.members[0].name, catalog.members[1].name];
  const categories = catalog.categories.filter((category) => !category.archived);
  const categoryOptions = (
    <>
      <option value="">Sem categoria / revisar</option>
      {categories.map((category) => (
        <option key={category.id} value={category.id}>
          {category.name}
        </option>
      ))}
    </>
  );
  const unavailable = rows.some((row) => row.importUndoneAt !== null || row.cents === null);
  const disabled = busy || refreshing || saved || unavailable;
  const fieldError = (path: FieldPath<Fields>) =>
    form.getFieldState(path, form.formState).error?.message;
  const inlineError = (path: FieldPath<Fields>) =>
    fieldError(path) && (
      <p role="alert" id={`review-error-${path}`}>
        {fieldError(path)}
      </p>
    );
  const register = (path: FieldPath<Fields>) => ({
    ...form.register(path),
    'aria-invalid': !!fieldError(path),
    'aria-describedby': fieldError(path) ? `review-error-${path}` : undefined,
  });
  const categoryName = (id: string | null) =>
    catalog.categories.find((category) => category.id === id)?.name ?? 'Sem categoria';
  const memberName = (id: string | null) =>
    catalog.members.find((member) => member.id === id)?.name ?? 'Não informado';
  async function preview() {
    if (sending.current || disabled) return false;
    sending.current = true;
    setError('');
    form.clearErrors();
    try {
      const values = form.getValues();
      if (values.reason.trim().length < 3) {
        setError('Informe o motivo com pelo menos três caracteres.');
        form.setError('reason', { message: 'Informe o motivo com pelo menos três caracteres.' });
        form.setFocus('reason');
        return false;
      }
      if (!values.economicType) {
        form.setError('economicType', { message: 'Escolha o tipo econômico.' });
        form.setFocus('economicType');
        return false;
      }
      const existing = obligations.find((obligation) => obligation.id === values.obligationId);
      let purchasePeriod = first.period;
      if (creates && single) {
        try {
          purchasePeriod = `${parsePeriod(values.period)}-01`;
        } catch {
          form.setError('period', {
            message: 'Informe uma competência válida no formato MM/aaaa.',
          });
          form.setFocus('period');
          return false;
        }
      }
      const payload = reviewPayloadSchema.parse({
        economicType: values.economicType,
        categoryId: values.categoryId || null,
        operatorId: values.operatorId || null,
        records: rows.map((row) => {
          let purchase: ReviewPayload['records'][number]['purchase'] = null;
          if (creates && !row.hasObligation) {
            const parsed = purchaseFields.parse({
              description: single ? values.description : 'Despesa classificada',
              period: single ? purchasePeriod : row.period,
              dueDate: single ? values.dueDate : formatCivil(row.date),
              total: formatBRL(row.cents),
              reason: values.reason,
              components: single
                ? values.components
                : [
                    {
                      ...values.components[0],
                      description: values.economicType === 'FEE' ? 'Encargo' : 'Consumo',
                      kind: values.economicType === 'FEE' ? 'FEE' : 'BASE',
                      cents: formatBRL(row.cents),
                    },
                  ],
            });
            purchase = {
              ...parsed,
              components: parsed.components.map((component, index) => ({
                ...component,
                categoryId: single ? values.components[index].categoryId || null : null,
              })),
            };
          }
          return {
            id: row.id,
            version: row.version,
            purchase,
            obligationId: !row.hasObligation ? (existing?.id ?? null) : null,
            obligationVersion: !row.hasObligation ? (existing?.version ?? null) : null,
          };
        }),
      });
      setBusy(true);
      const result = await previewReview(payload);
      if (!result.ok) {
        setError(result.message);
        return false;
      }
      setReview({ payload, preview: result.data, reason: values.reason.trim() });
      return true;
    } catch (failure) {
      if (failure instanceof z.ZodError) {
        const issue = failure.issues[0];
        const path = (
          issue.path[0] === 'total' ? 'components.0.cents' : issue.path.join('.')
        ) as FieldPath<Fields>;
        form.setError(path, { message: issue.message });
        form.setFocus(path);
      }
      setError(
        'Revise os campos: escolha o tipo, informe datas e composição válida, com valores e percentuais exatos. Seus campos foram preservados.',
      );
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  async function confirm() {
    if (sending.current || !review)
      return { ok: false as const, message: 'Revise os dados antes de confirmar.' };
    sending.current = true;
    setBusy(true);
    const identity = JSON.stringify(review);
    const key = keys.current.get(identity) ?? crypto.randomUUID();
    keys.current.set(identity, key);
    try {
      const result = await confirmReview({ ...review, key });
      if (!result.ok && result.code === 'VERSION_CONFLICT') setConflict(true);
      if (result.ok) {
        setSaved(true);
        onSaved?.();
        startTransition(() => router.refresh());
      }
      return result;
    } catch {
      return {
        ok: false as const,
        message:
          'Resultado não confirmado. Seus campos foram preservados; confira o histórico antes de tentar novamente.',
      };
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  async function reload() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError('');
    setReview(null);
    setEpoch((value) => value + 1);
    try {
      const result = await reloadReviewRecords(rows.map((row) => row.id));
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setReloaded(rows);
      setRows(result.data.records);
      setConflict(false);
      keys.current.clear();
    } catch {
      setError('Não foi possível recarregar. Seus campos e a seleção anterior foram preservados.');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="section-group stack" aria-label="Classificar selecionados">
      <h3>{single ? 'Classificar este lançamento' : 'Classificar lançamentos selecionados'}</h3>
      <p>
        {rows.length} {rows.length === 1 ? 'lançamento selecionado' : 'lançamentos selecionados'}.
      </p>
      {hidden && (
        <p role="status">Mostre os valores para classificar. Seus campos permanecem preservados.</p>
      )}
      {unavailable && (
        <p role="status">
          Um registro foi desfeito ou ainda não tem valor em BRL. A classificação está bloqueada;
          seus campos permanecem preservados.
        </p>
      )}
      {reloaded && !hidden && (
        <section className="section-group stack" aria-label="Dados atuais após recarregar">
          <h4>Dados atuais após recarregar</h4>
          <p>
            Confira as diferenças da base. Seus campos de edição permanecem como você os preencheu.
          </p>
          <ul className="purchase-list">
            {rows.map((row, index) => (
              <li key={row.id}>
                <h4>{row.description}</h4>
                <p>
                  Versão anterior {reloaded[index].version} · versão atual {row.version}
                </p>
                <p>
                  Valor anterior: <MoneyValue cents={reloaded[index].cents} /> · valor atual:{' '}
                  <MoneyValue cents={row.cents} />
                </p>
                <p>
                  Categoria anterior: {categoryName(reloaded[index].categoryId)} · categoria atual:{' '}
                  {categoryName(row.categoryId)}
                </p>
                <p>
                  Classificação anterior: {economicLabels[reloaded[index].economicType]} · atual:{' '}
                  {economicLabels[row.economicType]}
                </p>
                <p>
                  Origem atual: {sourceLabels[row.source]} ·{' '}
                  {row.status === 'POSTED' ? 'Processado' : 'Pendente'} ·{' '}
                  {reviewLabels[row.reviewState]}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
      {conflict && !hidden && (
        <Button
          variant="outline"
          type="button"
          disabled={busy}
          onClick={reload}
          size="icon"
          aria-label="Recarregar dados mantendo edição"
          title="Recarregar dados mantendo edição"
        >
          <Icon name="refresh" />
        </Button>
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
        <fieldset className="form-fields purchase-editor" disabled={disabled}>
          <label>
            Tipo econômico da classificação
            <select {...register('economicType')}>
              <option value="">Escolha o tipo econômico</option>
              {Object.entries(economicLabels)
                .filter(([value]) => value !== 'UNCLASSIFIED')
                .map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
            </select>
          </label>
          {inlineError('economicType')}
          <label>
            Categoria da classificação
            <select {...form.register('categoryId')}>{categoryOptions}</select>
          </label>
          <label>
            Responsável operacional da classificação
            <select {...form.register('operatorId')}>
              <option value="">Não informado</option>
              {catalog.members.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                </option>
              ))}
            </select>
          </label>
          {rows.some((row) => row.hasObligation) && (
            <p>
              Compras já vinculadas mantêm seus componentes e rateios aprovados. A classificação não
              os recalcula.
            </p>
          )}
          {single &&
            !first.hasObligation &&
            ['EXPENSE', 'FEE'].includes(type) &&
            obligations.length > 0 && (
              <label>
                Compra existente
                <select {...form.register('obligationId')}>
                  <option value="">Criar despesa com a composição abaixo</option>
                  {obligations.map((obligation) => (
                    <option key={obligation.id} value={obligation.id}>
                      {obligation.description} · {formatBRL(obligation.cents)}
                    </option>
                  ))}
                </select>
              </label>
            )}
          {creates && (
            <>
              {single ? (
                <>
                  <label>
                    Descrição da despesa
                    <input maxLength={200} {...register('description')} />
                  </label>
                  {inlineError('description')}
                  <PeriodField
                    id="review-period"
                    label="Competência da despesa"
                    {...form.register('period')}
                    error={fieldError('period')}
                  />
                  <CivilDateField
                    id="review-due"
                    label="Vencimento da despesa"
                    {...form.register('dueDate')}
                    error={fieldError('dueDate')}
                  />
                </>
              ) : (
                <p>
                  Uma despesa por movimento ainda sem vínculo, com sua própria data e valor. A
                  política abaixo será aplicada a cada valor; a prévia mostra cada resultado.
                </p>
              )}
              {(single ? fields : fields.slice(0, 1)).map((field, index) => {
                const prefix = `review-component-${index}`,
                  mode = components[index]?.policy?.mode;
                return (
                  <fieldset key={field.id} className="form-fields purchase-component">
                    <legend>
                      {single ? `Componente ${index + 1}` : 'Política para os selecionados'}
                    </legend>
                    {single && (
                      <>
                        <label>
                          Descrição do componente {index + 1}
                          <input maxLength={200} {...register(`components.${index}.description`)} />
                        </label>
                        {inlineError(`components.${index}.description`)}
                        <label>
                          Tipo do componente {index + 1}
                          <select {...form.register(`components.${index}.kind`)}>
                            <option value="BASE">Consumo</option>
                            <option value="FEE">Encargo</option>
                            <option value="DISCOUNT">Desconto</option>
                          </select>
                        </label>
                        <MoneyField
                          id={`${prefix}-cents`}
                          label={`Valor do componente ${index + 1} em reais`}
                          {...form.register(`components.${index}.cents`)}
                          error={fieldError(`components.${index}.cents`)}
                        />
                        <label>
                          Categoria do componente {index + 1}
                          <select {...form.register(`components.${index}.categoryId`)}>
                            <option value="">Usar categoria da classificação</option>
                            {categories.map((category) => (
                              <option key={category.id} value={category.id}>
                                {category.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      </>
                    )}
                    <label>
                      {single
                        ? `Responsabilidade do componente ${index + 1}`
                        : 'Responsabilidade para os selecionados'}
                      <select {...form.register(`components.${index}.policy.mode`)}>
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
                    </label>
                    {mode === 'CUSTOM_AMOUNT' &&
                      ([0, 1] as const).map((member) => (
                        <MoneyField
                          key={member}
                          id={`${prefix}-amount-${member}`}
                          label={`Valor de ${names[member]} no componente ${index + 1}`}
                          {...form.register(`components.${index}.policy.amounts.${member}`)}
                          error={fieldError(`components.${index}.policy.amounts.${member}`)}
                        />
                      ))}
                    {mode === 'CUSTOM_PERCENT' &&
                      ([0, 1] as const).map((member) => (
                        <label key={member}>
                          Percentual de {names[member]} no componente {index + 1}
                          <input
                            inputMode="decimal"
                            maxLength={6}
                            {...register(`components.${index}.policy.points.${member}`)}
                          />
                          <span className="field-help">
                            De 0 a 100, com até duas casas; a soma deve ser 100.
                          </span>
                          {inlineError(`components.${index}.policy.points.${member}`)}
                        </label>
                      ))}
                    {single && fields.length > 1 && (
                      <Button variant="outline" type="button" onClick={() => remove(index)}>
                        Remover componente {index + 1}
                      </Button>
                    )}
                  </fieldset>
                );
              })}
              {single && (
                <Button
                  variant="outline"
                  type="button"
                  disabled={fields.length >= 100}
                  onClick={() => append({ ...blank })}
                >
                  Adicionar componente
                </Button>
              )}
            </>
          )}
          <label>
            Motivo da classificação
            <input maxLength={500} {...register('reason')} />
          </label>
          {inlineError('reason')}
          <FinancialConfirmation
            key={epoch}
            triggerLabel="Revisar classificação"
            title="Confirmar classificação dos selecionados"
            beforeOpen={preview}
            onConfirm={confirm}
          >
            {review && (
              <>
                <p>
                  {review.preview.count} registros selecionados. Nenhum pagamento será confirmado.
                </p>
                <ul className="purchase-list">
                  {review.preview.records.map((record) => (
                    <li key={record.id}>
                      <h3>{record.description}</h3>
                      <MoneyValue cents={record.cents} />
                      <p>
                        {sourceLabels[record.source]} ·{' '}
                        {record.status === 'POSTED' ? 'Processado' : 'Pendente'}
                      </p>
                      <p>
                        Antes: {economicLabels[record.before.economicType]} ·{' '}
                        {reviewLabels[record.before.reviewState]}
                      </p>
                      <p>
                        Depois: {economicLabels[record.after.economicType]} · Classificação
                        confirmada
                      </p>
                      <p>
                        Categoria anterior: {categoryName(record.before.categoryId)} · Categoria
                        após: {categoryName(record.after.categoryId)}
                      </p>
                      <p>
                        Responsável operacional anterior: {memberName(record.before.operatorId)} ·
                        Responsável operacional após: {memberName(record.after.operatorId)}
                      </p>
                      {record.purchase && (
                        <>
                          <PurchaseSummary approval={record.purchase} names={names} />
                          <ul>
                            {record.purchase.components.map((component, index) => (
                              <li key={index}>
                                Categoria de {component.description}:{' '}
                                {categoryName(component.categoryId ?? record.after.categoryId)}
                              </li>
                            ))}
                          </ul>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
                {conflict && (
                  <Button
                    variant="outline"
                    type="button"
                    disabled={busy}
                    onClick={reload}
                    size="icon"
                    aria-label="Recarregar dados mantendo edição"
                    title="Recarregar dados mantendo edição"
                  >
                    <Icon name="refresh" />
                  </Button>
                )}
              </>
            )}
          </FinancialConfirmation>
        </fieldset>
        {busy && <p role="status">Conferindo a classificação…</p>}
        {saved && !onSaved && (
          <p role="status">Classificação registrada. Os pagamentos permanecem como estavam.</p>
        )}
      </form>
    </section>
  );
}
