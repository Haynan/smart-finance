'use client';
import { Button } from '@/components/ui/button';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useForm, type FieldErrors } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import { onboardingFields, onboardingSteps } from '@/domain/onboarding';
import { MoneyField, PeriodField, CivilDateField, MoneyValue } from '@/components/financial-fields';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { savePreparation } from './actions';

type Fields = z.input<typeof onboardingFields>;
type Step = (typeof onboardingSteps)[number];
const labels = {
  profile: 'Perfil',
  income: 'Renda em rascunho',
  cutoff: 'Corte inicial em rascunho',
  integrations: 'Preparar integrações',
  ready: 'Preparação salva',
};
export function PreparationForm({
  initial,
  initialStep,
  version,
  idempotencyKey,
}: {
  initial: Fields;
  initialStep: Step;
  version: number;
  idempotencyKey: string;
}) {
  const [step, setStep] = useState(initialStep);
  const [summary, setSummary] = useState(initial);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const command = useRef({ version, key: idempotencyKey });
  const sending = useRef(false);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    stepHeading.current?.focus();
  }, [step]);
  const form = useForm({ resolver: zodResolver(onboardingFields), defaultValues: initial });
  function showInvalid(errors: FieldErrors<Fields>) {
    setStep(errors.name ? 'profile' : errors.income || errors.period ? 'income' : 'cutoff');
  }
  async function persist(next: Step) {
    if (sending.current) return { ok: false as const, message: 'Aguarde o envio atual.' };
    sending.current = true;
    setPending(true);
    setMessage('');
    try {
      const values = form.getValues();
      const result = await savePreparation(
        values,
        next,
        command.current.version,
        command.current.key,
      );
      if (!result.ok) {
        setMessage(result.message);
        return result;
      }
      command.current = { version: result.version, key: crypto.randomUUID() };
      setSummary(values);
      setStep(next);
      return { ok: true as const };
    } catch {
      const message = 'Não foi possível confirmar o salvamento. Tente novamente com estes dados.';
      setMessage(message);
      return { ok: false as const, message };
    } finally {
      sending.current = false;
      setPending(false);
    }
  }
  const preview = onboardingFields.safeParse(summary);
  return (
    <section className="section-group stack">
      <h2>Sua preparação</h2>
      <p>
        Salve cada etapa para retomar depois. Estes valores são rascunhos; não geram renda
        confirmada, rateio nem saldo inicial.
      </p>
      <ol className="onboarding-steps">
        {onboardingSteps.map((value) => (
          <li key={value} aria-current={value === step ? 'step' : undefined}>
            {labels[value]}
          </li>
        ))}
      </ol>
      <h3 ref={stepHeading} tabIndex={-1}>
        {labels[step]}
      </h3>
      {message && <p role="alert">{message}</p>}
      <form
        className="form-panel"
        method="post"
        noValidate
        onSubmit={(event) => {
          void form.handleSubmit(async () => {
            const index = onboardingSteps.indexOf(step);
            await persist(onboardingSteps[Math.min(index + 1, onboardingSteps.length - 1)]);
          }, showInvalid)(event);
        }}
      >
        <fieldset className="form-fields" disabled={!form.formState.isReady || pending}>
          {step === 'profile' && (
            <div className="field">
              <label htmlFor="display-name">Nome de exibição</label>
              <input
                id="display-name"
                defaultValue={initial.name}
                {...form.register('name')}
                aria-invalid={!!form.formState.errors.name}
                aria-describedby={form.formState.errors.name ? 'display-name-error' : undefined}
              />
              {form.formState.errors.name && (
                <p role="alert" id="display-name-error">
                  {form.formState.errors.name.message}
                </p>
              )}
            </div>
          )}
          {step === 'income' && (
            <>
              <MoneyField
                id="draft-income"
                label="Renda para preparar"
                defaultValue={initial.income}
                {...form.register('income')}
                error={form.formState.errors.income?.message}
              />
              <p>Opcional. Não confirmada; nenhuma renda de exemplo é preenchida.</p>
              <PeriodField
                id="draft-period"
                label="Competência da renda"
                defaultValue={initial.period}
                {...form.register('period')}
                error={form.formState.errors.period?.message}
              />
            </>
          )}
          {step === 'cutoff' && (
            <CivilDateField
              id="draft-cutoff"
              label="Corte inicial para preparar"
              defaultValue={initial.cutoff}
              {...form.register('cutoff')}
              error={form.formState.errors.cutoff?.message}
            />
          )}
          {(step === 'integrations' || step === 'ready') && (
            <>
              <p>Integração bancária: não liberada</p>
              <p>
                Você pode começar com registros manuais. Pluggy mock usa somente demonstração;
                sandbox externo depende de configuração e verificação. Não conecte contas pessoais.
              </p>
              <dl>
                <dt>Renda em rascunho</dt>
                <dd>
                  <MoneyValue cents={preview.success ? preview.data.income : null} />
                </dd>
                <dt>Corte inicial em rascunho</dt>
                <dd>{summary.cutoff || 'Não informado'}</dd>
              </dl>
              <p>
                O rascunho não participa do rateio. Confira as rendas confirmadas da competência;
                ausência ou total zero impedem o proporcional. Fechamento exige revisão da renda
                aplicável.
              </p>
            </>
          )}
          {step !== 'ready' && step !== 'integrations' && (
            <Button type="submit">{pending ? 'Salvando…' : 'Salvar e continuar'}</Button>
          )}
          {step === 'integrations' && (
            <FinancialConfirmation
              triggerLabel="Revisar preparação"
              title="Conferir preparação inicial"
              onConfirm={async () => {
                let result: { ok: true } | { ok: false; message: string } = {
                  ok: false,
                  message: 'Revise os campos preenchidos.',
                };
                await form.handleSubmit(async () => {
                  result = await persist('ready');
                }, showInvalid)();
                return result;
              }}
            >
              <p>Rascunho; não confirma renda nem altera o corte da família.</p>
              <p>
                Renda: <MoneyValue cents={preview.success ? preview.data.income : null} /> · Corte:{' '}
                {summary.cutoff || 'Não informado'}
              </p>
            </FinancialConfirmation>
          )}
          {step !== 'profile' && (
            <Button variant="outline" type="button" onClick={() => setStep('profile')}>
              Revisar desde o perfil
            </Button>
          )}
        </fieldset>
      </form>
      {pending && <p role="status">Salvando sua preparação…</p>}
      {step === 'ready' && (
        <>
          <Link className="action-link" href="/app/configuracoes/rendas">
            Confirmar rendas por competência
          </Link>
          <Link className="action-link" href="/app/lancamentos">
            Começar com registros manuais
          </Link>
        </>
      )}
    </section>
  );
}
