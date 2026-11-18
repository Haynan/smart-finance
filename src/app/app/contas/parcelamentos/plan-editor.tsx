'use client';

import { useContext, useEffect, useRef, useState } from 'react';
import { useForm, useWatch, type FieldPath } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { CivilDateField, MoneyField, MoneyValue, PeriodField } from '@/components/financial-fields';
import { ContentPanel } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { HiddenValues } from '@/components/privacy';
import { PurchaseSummary, responsibilityLabels } from '@/components/purchase-summary';
import {
  cardPurchasePlanTermsSchema,
  type CardPurchasePlanPayload,
  type CardPurchasePlanPreview,
} from '@/domain/card-purchase-plans';
import { formatCivil, formatPeriod, parsePeriod } from '@/domain/dates/civil';
import { MAX_INSTALLMENTS } from '@/domain/installments';
import { purchaseFields } from '@/domain/purchase-fields';
import type { CommandResult } from '@/server/commands/result';
import type { ManualCatalog } from '@/server/manual-catalog';

type CreatePlan = {
  payload: CardPurchasePlanPayload;
  preview: CardPurchasePlanPreview;
  version: 0;
  key: string;
  reason: string;
};
type Review = {
  request: CreatePlan;
  accountName: string;
  categoryName: string;
  names: [string, string];
};
type Receipt = { id: string; version: number; correlationId: string };
export type CardPurchasePlanAdoption = Omit<
  CardPurchasePlanPayload['adoptOccurrences'][number],
  'number'
> & { accountId: string; description: string; cents: string; period: string };
type Props = {
  catalog: ManualCatalog;
  query: string;
  adoption?: CardPurchasePlanAdoption;
  previewAction: (
    payload: CardPurchasePlanPayload,
  ) => Promise<CommandResult<CardPurchasePlanPreview>>;
  createAction: (request: CreatePlan) => Promise<CommandResult<{ id: string }>>;
};

const terms = cardPurchasePlanTermsSchema.shape;
const fields = z
  .object({
    accountId: z.uuid('Selecione um cartão.'),
    categoryId: z.uuid('Selecione uma categoria.'),
    description: terms.description,
    contractDate: purchaseFields.shape.dueDate,
    firstPeriod: z.string().transform((value, ctx) => {
      try {
        return `${parsePeriod(value)}-01`;
      } catch {
        ctx.addIssue({ code: 'custom', message: 'Informe uma competência válida em MM/aaaa.' });
        return z.NEVER;
      }
    }),
    firstDueDate: purchaseFields.shape.dueDate,
    totalCents: purchaseFields.shape.total.pipe(terms.totalCents),
    installmentCount: z
      .string()
      .refine(
        (value) =>
          /^\d{1,4}$/.test(value) && Number(value) >= 1 && Number(value) <= MAX_INSTALLMENTS,
        `Informe um número inteiro de parcelas entre 1 e ${MAX_INSTALLMENTS}.`,
      )
      .transform(Number),
    adoptionNumber: z.string(),
    responsibility: purchaseFields.shape.components.element.shape.policy,
    reason: purchaseFields.shape.reason,
  })
  .superRefine(({ totalCents, installmentCount, responsibility }, ctx) => {
    if (BigInt(totalCents) < BigInt(installmentCount))
      ctx.addIssue({
        code: 'custom',
        path: ['totalCents'],
        message: 'Informe ao menos um centavo por parcela.',
      });
    if (
      responsibility.mode === 'CUSTOM_AMOUNT' &&
      BigInt(responsibility.amounts[0]) + BigInt(responsibility.amounts[1]) !== BigInt(totalCents)
    )
      ctx.addIssue({
        code: 'custom',
        path: ['responsibility', 'amounts', 0],
        message: 'A soma dos valores deve corresponder ao total da compra.',
      });
    if (
      responsibility.mode === 'CUSTOM_PERCENT' &&
      BigInt(responsibility.points[0]) + BigInt(responsibility.points[1]) !== 10000n
    )
      ctx.addIssue({
        code: 'custom',
        path: ['responsibility', 'points', 0],
        message: 'A soma dos percentuais deve ser 100%.',
      });
  });

function Field({
  id,
  label,
  error,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error && (
        <p role="alert" id={`${id}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}

function PlanPreview({ review }: { review: Review }) {
  const [expanded, setExpanded] = useState(false);
  const {
    request: { preview, reason },
    accountName,
    categoryName,
    names,
  } = review;
  const count = preview.occurrences.length;
  const adoptions = preview.adoptOccurrences ?? [];
  const adopted = new Map(adoptions.map(({ number, approval }) => [number, approval]));
  const occurrence = ({
    sequence,
    approval: planned,
  }: CardPurchasePlanPreview['occurrences'][number]) => {
    const approval = adopted.get(sequence) ?? planned;
    return (
      <li key={sequence} className="grid gap-1 border-t py-3">
        <p className="font-semibold">
          Parcela {sequence} de {count}
        </p>
        <p>
          Competência {formatPeriod(approval.period.slice(0, 7))} ·{' '}
          {sequence === count ? 'Vencimento final' : 'Vencimento'} {formatCivil(approval.dueDate)}
        </p>
        <p className="break-words">
          <MoneyValue cents={approval.total} /> · {names[0]}{' '}
          <MoneyValue cents={approval.shares[0]} /> · {names[1]}{' '}
          <MoneyValue cents={approval.shares[1]} />
        </p>
      </li>
    );
  };
  return (
    <section className="stack">
      <h3 className="break-words">{preview.description}</h3>
      <p className="break-words">
        {accountName} · {categoryName}
      </p>
      <p>Data da compra {formatCivil(preview.contractDate)}</p>
      <dl className="summary-grid">
        <div>
          <dt>Total informativo</dt>
          <dd className="financial-value">
            <MoneyValue cents={preview.totalCents} />
          </dd>
        </div>
        {preview.approval.shares.map((share, index) => (
          <div key={index}>
            <dt>{names[index]}</dt>
            <dd>
              <MoneyValue cents={share} />
            </dd>
          </div>
        ))}
      </dl>
      {preview.approval.incomeBasis && (
        <p>
          Rendas confirmadas de {formatPeriod(preview.contractPeriod.slice(0, 7))} para todo o
          plano.
        </p>
      )}
      <p>
        O plano reúne {count === 1 ? 'uma parcela' : `${count} parcelas`}. Nenhum pagamento será
        registrado.
      </p>
      {adoptions.map(({ number, transaction, approval }) => {
        const plannedDueDate = preview.occurrences[number - 1].approval.dueDate;
        return (
          <section key={number} className="stack">
            <h3>Parcela {number} · Compra classificada</h3>
            <p className="break-words">
              {transaction.description} · {formatCivil(transaction.date)}
            </p>
            <p>A classificação e o rateio originais serão preservados com a obrigação existente.</p>
            {approval.dueDate !== plannedDueDate && (
              <p>
                Vencimento no calendário do plano {formatCivil(plannedDueDate)} · Vencimento
                preservado {formatCivil(approval.dueDate)}
              </p>
            )}
            <details className="disclosure">
              <summary>Conferir composição e rateio originais</summary>
              <PurchaseSummary approval={approval} names={names} />
            </details>
          </section>
        );
      })}
      <ol>{preview.occurrences.slice(0, 1).map(occurrence)}</ol>
      {count > 2 && (
        <details className="disclosure" onToggle={(event) => setExpanded(event.currentTarget.open)}>
          <summary>Mostrar {count - 2} parcelas intermediárias</summary>
          {expanded && <ol start={2}>{preview.occurrences.slice(1, -1).map(occurrence)}</ol>}
        </details>
      )}
      {count > 1 && <ol start={count}>{preview.occurrences.slice(-1).map(occurrence)}</ol>}
      <p className="break-words">Motivo: {reason}</p>
    </section>
  );
}

export function CardPurchasePlanEditor({
  catalog,
  query,
  adoption,
  previewAction,
  createAction,
}: Props) {
  const hidden = useContext(HiddenValues);
  const accounts = catalog.accounts.filter(
    (account) => account.type === 'CREDIT_CARD' && (!adoption || account.id === adoption.accountId),
  );
  const categories = catalog.categories.filter(
    (category) => category.kind === 'CONSUMPTION' && !category.archived,
  );
  const names: [string, string] = [catalog.members[0].name, catalog.members[1].name];
  const [review, setReview] = useState<Review | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState('');
  const sending = useRef(false);
  const receiptNode = useRef<HTMLParagraphElement>(null);
  const form = useForm({
    resolver: zodResolver(fields),
    defaultValues: {
      accountId: adoption?.accountId ?? '',
      categoryId: '',
      description: '',
      contractDate: '',
      firstPeriod: '',
      firstDueDate: '',
      totalCents: '',
      installmentCount: '',
      adoptionNumber: '',
      responsibility: { mode: 'HALF' },
      reason: '',
    },
  });
  const mode = useWatch({ control: form.control, name: 'responsibility.mode' });
  useEffect(() => {
    if (!receipt || hidden) return;
    // Permite que o diálogo finalize a devolução do foco.
    const timer = setTimeout(() => receiptNode.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [hidden, receipt]);

  async function prepare() {
    if (sending.current || hidden || receipt) return false;
    if (uncertain) return review !== null;
    setReview(null);
    setError('');
    sending.current = true;
    try {
      if (!(await form.trigger(undefined, { shouldFocus: true }))) return false;
      const { reason, adoptionNumber, ...values } = fields.parse(form.getValues());
      const number = Number(adoptionNumber);
      if (
        adoption &&
        (!/^\d{1,4}$/.test(adoptionNumber) || number < 1 || number > values.installmentCount)
      ) {
        form.setError(
          'adoptionNumber',
          {
            type: 'validate',
            message: `Indique a parcela desta compra, de 1 a ${values.installmentCount}.`,
          },
          { shouldFocus: true },
        );
        return false;
      }
      const account = accounts.find((item) => item.id === values.accountId);
      const category = categories.find((item) => item.id === values.categoryId);
      if (!account || !category) {
        setError('Selecione um cartão e uma categoria disponíveis.');
        return false;
      }
      const payload: CardPurchasePlanPayload = {
        ...values,
        adoptOccurrences: adoption
          ? [
              {
                number,
                transactionId: adoption.transactionId,
                transactionVersion: adoption.transactionVersion,
                obligationId: adoption.obligationId,
                obligationVersion: adoption.obligationVersion,
              },
            ]
          : [],
      };
      setBusy(true);
      const result = await previewAction(payload);
      if (!result.ok) {
        setError(result.message);
        return false;
      }
      setReview({
        request: { payload, preview: result.data, version: 0, key: crypto.randomUUID(), reason },
        accountName: account.name,
        categoryName: category.name,
        names,
      });
      return true;
    } catch {
      setError('Não foi possível gerar a prévia. Seu rascunho foi preservado.');
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  async function confirm() {
    if (sending.current || hidden || receipt || !review)
      return { ok: false as const, message: 'Feche a confirmação e revise os dados novamente.' };
    sending.current = true;
    setBusy(true);
    const unknownResult = {
      ok: false as const,
      message: 'Resultado não confirmado. Repita a mesma confirmação para consultar o resultado.',
    };
    try {
      const result = await createAction(review.request);
      if (result.ok)
        setReceipt({
          id: result.data.id,
          version: result.version,
          correlationId: result.correlationId,
        });
      else if (result.code === 'PROVIDER_UNAVAILABLE') {
        setUncertain(true);
        return unknownResult;
      } else if (result.code === 'VERSION_CONFLICT' || !uncertain) {
        // O comando consulta o replay antes de declarar conflito de versão.
        setUncertain(false);
        setReview(null);
      }
      return result;
    } catch {
      setUncertain(true);
      return unknownResult;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  if (hidden)
    return (
      <p role="status">
        Mostre os valores para acessar o parcelamento. Seus dados foram preservados.
      </p>
    );

  if (receipt)
    return (
      <ContentPanel title="Parcelamento registrado">
        <p ref={receiptNode} role="status" tabIndex={-1}>
          Plano de compra registrado.
        </p>
        <p>
          Versão {receipt.version} · Recibo {receipt.correlationId}
        </p>
        <PrivateLink
          className="action-link"
          href={`/app/contas/parcelamentos/${receipt.id}?${query}`}
        >
          Ver parcelamento registrado
        </PrivateLink>
      </ContentPanel>
    );

  function field(name: FieldPath<z.input<typeof fields>>) {
    const id = `card-plan-${name}`;
    const error = form.getFieldState(name, form.formState).error?.message;
    return {
      id,
      error,
      input: {
        id,
        ...form.register(name),
        'aria-invalid': !!error,
        'aria-describedby': error ? `${id}-error` : undefined,
      },
    };
  }
  const account = field('accountId');
  const category = field('categoryId');
  const description = field('description');
  const contractDate = field('contractDate');
  const firstPeriod = field('firstPeriod');
  const firstDueDate = field('firstDueDate');
  const total = field('totalCents');
  const count = field('installmentCount');
  const adoptionNumber = field('adoptionNumber');
  const responsibility = field('responsibility.mode');
  const reason = field('reason');
  return (
    <form
      className="form-panel stack"
      aria-label="Novo parcelamento"
      method="post"
      noValidate
      onSubmit={(event) => event.preventDefault()}
    >
      {error && <p role="alert">{error}</p>}
      {uncertain && (
        <p role="status">Repita a confirmação para recuperar o resultado deste envio.</p>
      )}
      {adoption && (
        <section className="stack" aria-label="Compra classificada para adoção">
          <PrivateLink
            className="action-link break-words"
            href={`/app/lancamentos/${adoption.transactionId}?${query}`}
          >
            {adoption.description}
          </PrivateLink>
          <p>
            Competência {formatPeriod(adoption.period.slice(0, 7))} ·{' '}
            <MoneyValue cents={adoption.cents} />
          </p>
        </section>
      )}
      <fieldset className="form-fields" disabled={busy || uncertain}>
        <Field id={account.id} label="Cartão" error={account.error}>
          <select {...account.input} required disabled={!!adoption}>
            <option value="">Selecione</option>
            {accounts.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </Field>
        <Field id={description.id} label="Descrição da compra" error={description.error}>
          <input {...description.input} required maxLength={200} />
        </Field>
        <Field id={category.id} label="Categoria" error={category.error}>
          <select {...category.input} required>
            <option value="">Selecione</option>
            {categories.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </Field>
        <CivilDateField
          {...contractDate.input}
          error={contractDate.error}
          label="Data da compra"
          required
        />
        <PeriodField
          {...firstPeriod.input}
          error={firstPeriod.error}
          label="Primeira competência"
          required
        />
        <CivilDateField
          {...firstDueDate.input}
          error={firstDueDate.error}
          label="Primeiro vencimento"
          required
        />
        <MoneyField {...total.input} error={total.error} label="Total em reais" required />
        <Field id={count.id} label="Número de parcelas" error={count.error}>
          <input {...count.input} required inputMode="numeric" maxLength={4} />
        </Field>
        {adoption && (
          <Field id={adoptionNumber.id} label="Parcela desta compra" error={adoptionNumber.error}>
            <input {...adoptionNumber.input} required inputMode="numeric" maxLength={4} />
          </Field>
        )}
        <Field id={responsibility.id} label="Responsabilidade" error={responsibility.error}>
          <select {...responsibility.input}>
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
        </Field>
        {mode === 'CUSTOM_AMOUNT' &&
          ([0, 1] as const).map((index) => {
            const amount = field(`responsibility.amounts.${index}`);
            return (
              <MoneyField
                key={index}
                {...amount.input}
                error={amount.error}
                label={`Valor de ${names[index]}`}
                required
              />
            );
          })}
        {mode === 'CUSTOM_PERCENT' &&
          ([0, 1] as const).map((index) => {
            const points = field(`responsibility.points.${index}`);
            return (
              <Field
                key={index}
                id={points.id}
                label={`Percentual de ${names[index]}`}
                error={points.error}
              >
                <input {...points.input} required inputMode="decimal" maxLength={6} />
              </Field>
            );
          })}
        <Field id={reason.id} label="Motivo do registro" error={reason.error}>
          <input {...reason.input} required maxLength={500} />
        </Field>
      </fieldset>
      <FinancialConfirmation
        triggerLabel="Revisar parcelamento"
        title="Confirmar parcelamento"
        beforeOpen={prepare}
        onConfirm={confirm}
      >
        {review && <PlanPreview review={review} />}
      </FinancialConfirmation>
      {busy && <p role="status">Conferindo parcelamento…</p>}
    </form>
  );
}
