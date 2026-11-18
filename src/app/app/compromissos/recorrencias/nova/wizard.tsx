'use client';

import { useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { CivilDateField, MoneyField, PeriodField } from '@/components/financial-fields';
import { HiddenValues } from '@/components/privacy';
import { useHydrated } from '@/components/use-hydrated';
import { PrivateLink } from '@/components/private-link';
import { formatPeriod, parseCivil, parsePeriod } from '@/domain/dates/civil';
import { moneyInput } from '@/domain/purchase-fields';
import { recurrenceSchema, type RecurrenceInput } from '@/domain/recurrences';
import { visibilityHref } from '@/domain/navigation';
import { createRecurrence } from '../actions';
import {
  RecurrenceSummary,
  recurrenceKinds,
  recurrenceRoute,
  responsibilityLabel,
  reviewMonths,
  type RecurrenceCatalog,
} from '../recurrence-summary';

const steps = ['Identificação', 'Agenda', 'Valor e rateio', 'Conferência'];
const stepFields: readonly (readonly string[])[] = [
  ['description', 'kind', 'categoryId', 'beneficiary'],
  ['firstPeriod', 'firstDueDate', 'intervalMonths', 'occurrenceCount', 'endPeriod', 'reminderDays'],
  [
    'regularCents',
    'estimatedCents',
    'accountId',
    'operationalPayerId',
    'expenseOwnerId',
    'responsibility',
    'adjustmentIndex',
    'adjustmentIntervalMonths',
    'adjustmentEvidence',
    'reviewMonth',
    'reviewDate',
  ],
];
const modes = [
  'INCOME_RATIO',
  'HALF',
  'PERSONAL_A',
  'PERSONAL_B',
  'CUSTOM_PERCENT',
  'CUSTOM_AMOUNT',
] as const;
const fieldMessages: Record<string, string> = {
  description: 'Informe um nome de 3 a 200 caracteres.',
  categoryId: 'Escolha uma categoria.',
  firstPeriod: 'Informe a competência no formato MM/aaaa.',
  firstDueDate: 'Informe uma data válida no formato dd/MM/aaaa.',
  intervalMonths: 'Informe um intervalo de 1 a 12 meses.',
  occurrenceCount: 'Informe de 1 a 1200 ocorrências ou deixe em branco.',
  endPeriod: 'Informe a última competência no formato MM/aaaa.',
  reminderDays: 'Informe de 0 a 30 dias ou deixe em branco.',
  regularCents: 'Informe o valor regular em reais, maior que zero.',
  estimatedCents: 'Informe uma estimativa válida em reais, maior que zero.',
  operationalPayerId: 'Escolha o responsável operacional.',
  responsibility: 'Informe percentuais válidos que somem 100%.',
  adjustmentIntervalMonths: 'Informe um intervalo de 1 a 120 meses.',
  reviewDate: 'Informe uma data de revisão válida no formato dd/MM/aaaa.',
};
const uncertain = 'Resultado não confirmado. Tente novamente com estes dados.';

function formatted(value: string, parse: (value: string) => string) {
  try {
    return parse(value);
  } catch {
    return '';
  }
}

function cents(value: string) {
  const parsed = moneyInput.safeParse(value);
  return parsed.success ? parsed.data : '';
}

function Field({
  name,
  label,
  error,
  children,
}: {
  name: string;
  label: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className="field">
      <label htmlFor={`recurrence-${name}`}>{label}</label>
      {children}
      {error && (
        <p role="alert" id={`recurrence-${name}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}

export function RecurrenceWizard({
  catalog,
  period,
  shell,
}: {
  catalog: RecurrenceCatalog;
  period: string;
  shell: string;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const hidden = useContext(HiddenValues);
  const hiddenNow = useRef(hidden);
  useEffect(() => {
    hiddenNow.current = hidden;
  }, [hidden]);
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState(() => ({
    description: '',
    kind: 'FIXED',
    categoryId: '',
    beneficiary: '',
    firstPeriod: formatPeriod(period),
    firstDueDate: '',
    intervalMonths: '1',
    occurrenceCount: '',
    endPeriod: '',
    reminderDays: '',
    regularCents: '',
    estimatedCents: '',
    accountId: '',
    operationalPayerId: '',
    expenseOwnerId: '',
    responsibility: 'INCOME_RATIO',
    percentA: '',
    percentB: '',
    shareA: '',
    shareB: '',
    adjustmentIndex: '',
    adjustmentIntervalMonths: '',
    adjustmentEvidence: '',
    reviewMonth: '',
    reviewDate: '',
  }));
  const [review, setReview] = useState<RecurrenceInput | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [locked, setLocked] = useState(false);
  const request = useRef<{ payload: RecurrenceInput; key: string } | null>(null);
  const sending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const moving = useRef(false);
  useEffect(() => {
    if (moving.current) {
      moving.current = false;
      heading.current?.focus();
    }
  }, [step]);
  useEffect(() => {
    if (Object.keys(errors).length) {
      const invalid = form.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
      const disclosure = invalid?.closest('details');
      if (disclosure) disclosure.open = true;
      invalid?.focus();
    }
  }, [errors]);

  const variable = draft.kind === 'VARIABLE';
  const adjustable = draft.kind === 'ADJUSTABLE';
  const mode =
    variable && draft.responsibility === 'CUSTOM_AMOUNT' ? 'INCOME_RATIO' : draft.responsibility;
  const percent = mode === 'CUSTOM_PERCENT';
  const customAmount = mode === 'CUSTOM_AMOUNT';
  const details = (name: keyof typeof draft, feedback = errors[name]) => {
    return {
      id: `recurrence-${name}`,
      value: name === 'responsibility' ? mode : draft[name],
      'aria-invalid': Boolean(feedback),
      'aria-describedby': feedback ? `recurrence-${name}-error` : undefined,
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const { value } = event.target;
        setDraft((previous) => ({ ...previous, [name]: value }));
      },
    };
  };
  const input = (
    name: keyof typeof draft,
    label: string,
    props: React.ComponentProps<'input'> = {},
    feedback = errors[name],
  ) => (
    <Field name={name} label={label} error={feedback}>
      <input {...details(name, feedback)} {...props} />
    </Field>
  );
  const select = (
    name: keyof typeof draft,
    label: string,
    children: ReactNode,
    feedback = errors[name],
  ) => (
    <Field name={name} label={label} error={feedback}>
      <select {...details(name, feedback)}>{children}</select>
    </Field>
  );
  const options = (values: RecurrenceCatalog['accounts']) =>
    values.map(({ id, name }) => (
      <option key={id} value={id}>
        {name}
      </option>
    ));

  function move(next: number) {
    moving.current = true;
    setErrors({});
    setError('');
    setStep(next);
  }

  function advance() {
    const firstPeriod = formatted(draft.firstPeriod, parsePeriod);
    const endPeriod = formatted(draft.endPeriod, parsePeriod);
    const parsed = recurrenceSchema.safeParse({
      description: draft.description,
      kind: draft.kind,
      categoryId: draft.categoryId,
      beneficiary: draft.beneficiary.trim() || null,
      accountId: draft.accountId || null,
      operationalPayerId: draft.operationalPayerId,
      expenseOwnerId: draft.expenseOwnerId || null,
      firstPeriod: `${firstPeriod}-01`,
      firstDueDate: formatted(draft.firstDueDate, parseCivil),
      intervalMonths: Number(draft.intervalMonths),
      occurrenceCount: draft.occurrenceCount ? Number(draft.occurrenceCount) : null,
      endPeriod: draft.endPeriod.trim() ? `${endPeriod}-01` : null,
      regularCents: variable ? null : cents(draft.regularCents),
      estimatedCents: variable && draft.estimatedCents.trim() ? cents(draft.estimatedCents) : null,
      adjustmentIndex: adjustable ? draft.adjustmentIndex.trim() || null : null,
      adjustmentIntervalMonths:
        adjustable && draft.adjustmentIntervalMonths
          ? Number(draft.adjustmentIntervalMonths)
          : null,
      adjustmentEvidence: adjustable ? draft.adjustmentEvidence.trim() || null : null,
      reviewMonth: draft.reviewMonth ? Number(draft.reviewMonth) : null,
      reviewDate:
        adjustable && draft.reviewDate.trim() ? formatted(draft.reviewDate, parseCivil) : null,
      reminderDays: draft.reminderDays ? Number(draft.reminderDays) : null,
      responsibility: percent
        ? { mode, points: [cents(draft.percentA), cents(draft.percentB)] }
        : customAmount
          ? { mode, amounts: [cents(draft.shareA), cents(draft.shareB)] }
          : { mode },
    });
    if (!parsed.success) {
      const issues: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const name = String(issue.path[0]);
        if (stepFields[step].includes(name)) {
          issues[name] =
            name === 'responsibility' && customAmount
              ? 'Os valores devem somar o valor regular em reais.'
              : (fieldMessages[name] ?? 'Revise este campo.');
        }
      }
      if (
        step === 1 &&
        endPeriod &&
        (draft.occurrenceCount || (firstPeriod && endPeriod < firstPeriod))
      )
        issues.endPeriod = draft.occurrenceCount
          ? 'Informe a última competência ou o número de ocorrências.'
          : 'A última competência precisa ser igual ou posterior à primeira.';
      if (Object.keys(issues).length || step === 2) {
        setErrors(issues);
        setError(Object.keys(issues).length ? '' : 'Revise os dados das etapas anteriores.');
        return;
      }
    }
    if (parsed.success && step === 2) {
      setReview(parsed.data);
      request.current = null;
    }
    move(step + 1);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hydrated || hidden || sending.current) return;
    if (step < 3) {
      advance();
      return;
    }
    if (!review) return;
    request.current ??= { payload: review, key: crypto.randomUUID() };
    sending.current = true;
    setPending(true);
    setError('');
    try {
      const result = await createRecurrence(request.current);
      if (result.ok) {
        router.push(
          visibilityHref(`${recurrenceRoute}/${result.data.id}?${shell}`, hiddenNow.current),
        );
        return;
      }
      setLocked(result.code === 'PROVIDER_UNAVAILABLE');
      setError(result.code === 'PROVIDER_UNAVAILABLE' ? uncertain : result.message);
    } catch {
      setLocked(true);
      setError(uncertain);
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  if (hidden)
    return (
      <p role="status">Mostre os valores para editar a recorrência. Seu rascunho foi preservado.</p>
    );
  return (
    <form
      ref={form}
      className="form-panel stack max-w-2xl"
      method="post"
      noValidate
      onSubmit={submit}
    >
      <header className="grid gap-1">
        <p className="text-sm text-muted-foreground">
          Etapa {step + 1} de {steps.length}
        </p>
        <h2 ref={heading} tabIndex={-1}>
          {steps[step]}
        </h2>
      </header>
      {error && <p role="alert">{error}</p>}
      <fieldset className="form-fields" disabled={!hydrated || pending}>
        {step === 0 && (
          <>
            {input('description', 'Nome', { maxLength: 200 })}
            {select(
              'kind',
              'Tipo',
              Object.entries(recurrenceKinds).map(([kind, label]) => (
                <option key={kind} value={kind}>
                  {label}
                </option>
              )),
            )}
            {select(
              'categoryId',
              'Categoria',
              <>
                <option value="">Escolha a categoria</option>
                {options(catalog.categories)}
              </>,
            )}
            {input('beneficiary', 'Beneficiário', { maxLength: 200 })}
          </>
        )}
        {step === 1 && (
          <>
            <PeriodField
              label="Primeira competência"
              {...details('firstPeriod')}
              error={errors.firstPeriod}
            />
            <CivilDateField
              label="Primeiro vencimento"
              {...details('firstDueDate')}
              error={errors.firstDueDate}
            />
            {input('intervalMonths', 'Intervalo em meses', { type: 'number', min: 1, max: 12 })}
            {input('occurrenceCount', 'Número de ocorrências', {
              type: 'number',
              min: 1,
              max: 1200,
              placeholder: 'Opcional',
            })}
            <PeriodField
              label="Última competência"
              {...details('endPeriod')}
              error={errors.endPeriod}
            />
            {input('reminderDays', 'Lembrete em dias', {
              type: 'number',
              min: 0,
              max: 30,
              placeholder: 'Sem lembrete',
            })}
          </>
        )}
        {step === 2 && (
          <>
            {variable ? (
              <MoneyField
                label="Estimativa por ocorrência"
                {...details('estimatedCents')}
                error={errors.estimatedCents}
                placeholder="Opcional"
              />
            ) : (
              <MoneyField
                label="Valor regular"
                {...details('regularCents')}
                error={errors.regularCents}
              />
            )}
            {select(
              'accountId',
              'Conta ou cartão esperado',
              <>
                <option value="">A definir</option>
                {options(catalog.accounts)}
              </>,
            )}
            {select(
              'operationalPayerId',
              'Responsável operacional',
              <>
                <option value="">Escolha o responsável</option>
                {options(catalog.members)}
              </>,
            )}
            {select(
              'expenseOwnerId',
              'Titularidade do gasto',
              <>
                <option value="">Do casal</option>
                {options(catalog.members)}
              </>,
            )}
            {select(
              'responsibility',
              'Rateio',
              modes
                .filter((value) => !variable || value !== 'CUSTOM_AMOUNT')
                .map((value) => (
                  <option key={value} value={value}>
                    {responsibilityLabel(value, catalog.members)}
                  </option>
                )),
              percent || customAmount ? '' : errors.responsibility,
            )}
            {percent && (
              <>
                {input(
                  'percentA',
                  `Percentual de ${catalog.members[0].name}`,
                  { inputMode: 'decimal', maxLength: 6 },
                  errors.responsibility,
                )}
                {input('percentB', `Percentual de ${catalog.members[1].name}`, {
                  inputMode: 'decimal',
                  maxLength: 6,
                })}
              </>
            )}
            {customAmount && (
              <>
                <MoneyField
                  label={`Valor de ${catalog.members[0].name}`}
                  {...details('shareA')}
                  error={errors.responsibility}
                />
                <MoneyField label={`Valor de ${catalog.members[1].name}`} {...details('shareB')} />
              </>
            )}
            {select(
              'reviewMonth',
              'Mês de revisão',
              <>
                <option value="">A definir</option>
                {reviewMonths.map((month, index) => (
                  <option key={month} value={index + 1}>
                    {month}
                  </option>
                ))}
              </>,
            )}
            {adjustable && (
              <details className="form-panel">
                <summary className="min-h-11 cursor-pointer py-3 font-semibold">
                  Condições de reajuste
                </summary>
                <div className="form-fields">
                  {input('adjustmentIndex', 'Índice de reajuste', {
                    maxLength: 120,
                    placeholder: 'A confirmar',
                  })}
                  {input('adjustmentIntervalMonths', 'Intervalo de reajuste em meses', {
                    type: 'number',
                    min: 1,
                    max: 120,
                  })}
                  <CivilDateField
                    label="Data de revisão"
                    {...details('reviewDate')}
                    error={errors.reviewDate}
                  />
                  {input('adjustmentEvidence', 'Evidência contratual', { maxLength: 500 })}
                </div>
              </details>
            )}
          </>
        )}
        {step === 3 && review && (
          <>
            <h3 className="break-words">{review.description}</h3>
            <RecurrenceSummary value={review} catalog={catalog} />
            <p className="text-sm text-muted-foreground">
              O cadastro define a recorrência. Pagamentos são registrados separadamente.
            </p>
          </>
        )}
        <div className="form-actions">
          {step === 0 ? (
            <Button asChild variant="outline">
              <PrivateLink href={`${recurrenceRoute}?${shell}`}>Voltar</PrivateLink>
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              disabled={locked}
              onClick={() => move(step - 1)}
            >
              Voltar
            </Button>
          )}
          <Button type="submit" className="min-h-12">
            {step < 3 ? 'Avançar' : 'Criar recorrência'}
          </Button>
        </div>
      </fieldset>
      {pending && <p role="status">Salvando recorrência…</p>}
    </form>
  );
}
