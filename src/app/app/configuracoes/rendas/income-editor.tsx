'use client';
import { Icon } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { useContext, useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import { incomeFields } from '@/domain/income-fields';
import {
  incomePercents,
  incomeSchema,
  resolveIncomeBasis,
  type Income,
  type IncomeBasis,
} from '@/domain/money/income';
import { formatBRL } from '@/domain/money/format';
import { formatPeriod } from '@/domain/dates/civil';
import { HiddenValues } from '@/components/privacy';
import { MoneyField, MoneyValue } from '@/components/financial-fields';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { confirmIncome } from './actions';
import { createAuthBrowser } from '@/lib/auth/browser';

export function IncomeSummary({
  basis,
  names,
  closed,
}: {
  basis: IncomeBasis;
  names: [string, string];
  closed: boolean;
}) {
  const hidden = useContext(HiddenValues);
  const percents = incomePercents(basis);
  return (
    <section className="surface stack" data-testid="income-basis">
      <h2>Base de contribuição</h2>
      {basis.status === 'unavailable' ? (
        <p role="status">
          Proporcional não calculável:{' '}
          {basis.reason === 'ZERO'
            ? 'renda total confirmada é zero.'
            : 'faltam rendas confirmadas dos dois integrantes.'}{' '}
          Escolha uma regra explícita quando cadastrar uma obrigação.
        </p>
      ) : (
        <>
          <p>
            {basis.status === 'projection'
              ? closed
                ? 'Projeção registrada no fechamento'
                : 'Projeção'
              : 'Pesos confirmados'}{' '}
            · Origem: {formatPeriod(basis.sourcePeriod.slice(0, 7))}
          </p>
          <ul>
            {basis.weights.map((value, index) => (
              <li key={index}>
                {names[index]}: <MoneyValue cents={value} /> ·{' '}
                {hidden ? 'Percentual oculto' : percents![index]}
              </li>
            ))}
          </ul>
          {basis.weights.some((value) => value === '0') && (
            <p>
              Um integrante tem renda zero; sua contribuição proporcional é zero, sem substituir a
              regra por metade para cada um.
            </p>
          )}
          {basis.status === 'projection' && !closed && (
            <p>
              Renda desta competência ainda não confirmada. Fechamento exige revisão; estes pesos
              são apenas uma projeção.
            </p>
          )}
        </>
      )}
    </section>
  );
}

export function IncomeEditor({
  memberId,
  name,
  period,
  row,
  rows,
  members,
  locked,
}: {
  memberId: string;
  name: string;
  period: string;
  row: Income | null;
  rows: Income[];
  members: [string, string];
  locked: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  const [refreshing, startTransition] = useTransition();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (saved) heading.current?.focus();
  }, [saved]);
  const hidden = useContext(HiddenValues);
  const router = useRouter();
  return (
    <section className="surface stack" data-testid={`income-${memberId}`}>
      <h3 ref={heading} tabIndex={-1}>
        Renda de {name}
      </h3>
      <p>
        {row?.confirmed
          ? 'Confirmada'
          : row
            ? 'Rascunho não considerado no rateio'
            : 'Não informada'}{' '}
        · {formatPeriod(period.slice(0, 7))}
      </p>
      <MoneyValue cents={row?.cents ?? null} />
      {locked ? (
        <p>Competência fechada; renda preservada.</p>
      ) : !open ? (
        <Button
          variant="outline"
          type="button"
          disabled={hidden || refreshing}
          size="icon"
          aria-label={refreshing ? 'Atualizando renda…' : 'Editar renda'}
          title={refreshing ? 'Atualizando renda…' : 'Editar renda'}
          onClick={() => {
            setSaved(false);
            setOpen(true);
          }}
        >
          <Icon name="edit" />
        </Button>
      ) : (
        <div hidden={hidden} inert={hidden}>
          <IncomeForm
            memberId={memberId}
            name={name}
            period={period}
            row={row}
            rows={rows}
            members={members}
            onSaved={() => {
              setOpen(false);
              setSaved(true);
              startTransition(() => router.refresh());
            }}
            onCancel={() => setOpen(false)}
          />
        </div>
      )}
      {saved && <p role="status">Renda confirmada.</p>}
      {hidden && !locked && <p>Mostre os valores para editar a renda.</p>}
    </section>
  );
}

function IncomeForm({
  memberId,
  name,
  period,
  row,
  rows,
  members,
  onSaved,
  onCancel,
}: {
  memberId: string;
  name: string;
  period: string;
  row: Income | null;
  rows: Income[];
  members: [string, string];
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [review, setReview] = useState<z.input<typeof incomeFields> | null>(null);
  const [pending, setPending] = useState(false);
  const [command, setCommand] = useState(() => ({
    version: row?.version ?? 0,
    key: crypto.randomUUID(),
  }));
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState('');
  const [reloaded, setReloaded] = useState<Income[] | null>(null);
  const currentRows = reloaded ?? rows;
  const sending = useRef(false);
  const initial = { amount: row ? formatBRL(row.cents).replace(/^R\$\s*/, '') : '', reason: '' };
  const form = useForm({ resolver: zodResolver(incomeFields), defaultValues: initial });
  const parsed = review ? incomeFields.safeParse(review) : null;
  const proposed = parsed?.success
    ? resolveIncomeBasis(period, members, [
        ...currentRows.filter((value) => value.memberId !== memberId),
        {
          memberId,
          period,
          cents: parsed.data.amount,
          confirmed: true,
          version: command.version + 1,
        },
      ])
    : null;
  const percentages = proposed ? incomePercents(proposed) : null;
  async function reload() {
    if (sending.current) return;
    sending.current = true;
    setPending(true);
    setNotice('');
    try {
      const response = await createAuthBrowser()
        .from('income_periods_read')
        .select('member_id,period,cents,confirmed,version')
        .eq('period', period);
      const latest = incomeSchema.array().parse(
        response.data?.map((value) => ({
          memberId: value.member_id,
          period: value.period,
          cents: value.cents,
          confirmed: value.confirmed,
          version: value.version,
        })),
      );
      const current = latest.find((value) => value.memberId === memberId);
      if (response.error || !current) throw new Error('INCOME_UNAVAILABLE');
      setReloaded(latest);
      setCommand({ version: current.version, key: crypto.randomUUID() });
      setReview(null);
      setConflict(false);
      setNotice(
        'Dados atualizados. Sua edição foi preservada; revise o efeito antes de confirmar.',
      );
    } catch {
      setNotice('Não foi possível atualizar os dados. Sua edição foi preservada. Tente novamente.');
    } finally {
      sending.current = false;
      setPending(false);
    }
  }
  return (
    <form
      className="form-panel"
      method="post"
      noValidate
      onSubmit={(event) => event.preventDefault()}
    >
      <fieldset className="form-fields" disabled={!form.formState.isReady || pending}>
        <MoneyField
          id={`income-value-${memberId}`}
          label="Renda em reais"
          defaultValue={initial.amount}
          {...form.register('amount')}
          error={form.formState.errors.amount?.message}
        />
        <div className="field">
          <label htmlFor={`income-reason-${memberId}`}>Motivo da confirmação</label>
          <input
            id={`income-reason-${memberId}`}
            {...form.register('reason')}
            maxLength={500}
            aria-invalid={!!form.formState.errors.reason}
            aria-describedby={
              form.formState.errors.reason ? `income-reason-error-${memberId}` : undefined
            }
          />
          {form.formState.errors.reason && (
            <p role="alert" id={`income-reason-error-${memberId}`}>
              {form.formState.errors.reason.message}
            </p>
          )}
        </div>
        <FinancialConfirmation
          key={command.key}
          triggerLabel="Revisar renda"
          title={`Confirmar renda de ${name}`}
          beforeOpen={async () => {
            const valid = await form.trigger(undefined, { shouldFocus: true });
            if (valid) setReview(form.getValues());
            return valid;
          }}
          onConfirm={async () => {
            if (sending.current || !review)
              return { ok: false, message: 'Aguarde a revisão dos dados.' };
            sending.current = true;
            setPending(true);
            try {
              const result = await confirmIncome({
                fields: review,
                memberId,
                period,
                ...command,
              });
              if (result.ok) onSaved();
              else if (result.code === 'VERSION_CONFLICT') setConflict(true);
              return result;
            } catch {
              return {
                ok: false,
                message: 'Não foi possível confirmar o resultado. Tente novamente com estes dados.',
              };
            } finally {
              sending.current = false;
              setPending(false);
            }
          }}
        >
          <p>
            Renda atual confirmada:{' '}
            <MoneyValue
              cents={
                currentRows.find((value) => value.memberId === memberId && value.confirmed)
                  ?.cents ?? null
              }
            />
          </p>
          <p>
            Renda: <MoneyValue cents={parsed?.success ? parsed.data.amount : null} /> · Competência:{' '}
            {formatPeriod(period.slice(0, 7))}
          </p>
          <p>
            Base após a confirmação:{' '}
            {percentages
              ? `${percentages[0]} / ${percentages[1]}`
              : 'proporcional indisponível até confirmar as duas rendas com total positivo'}
            .
          </p>
          <p>Parcelas aprovadas e meses fechados não serão recalculados.</p>
          <p>
            Novas obrigações poderão usar esses pesos; alterar ocorrências futuras já aprovadas
            exige outra ação com prévia.
          </p>
        </FinancialConfirmation>
        {conflict && (
          <Button
            variant="outline"
            type="button"
            onClick={reload}
            size="icon"
            aria-label="Recarregar dados sem perder edição"
            title="Recarregar dados sem perder edição"
          >
            <Icon name="refresh" />
          </Button>
        )}
        {notice && <p role="status">{notice}</p>}
        <Button
          variant="outline"
          type="button"
          size="icon"
          aria-label="Cancelar edição"
          title="Cancelar edição"
          onClick={onCancel}
        >
          <Icon name="x" />
        </Button>
      </fieldset>
    </form>
  );
}
