'use client';
import { useContext } from 'react';
import { formatBRL } from '@/domain/money/format';
import { HiddenValues } from './privacy';

type FieldProps = React.ComponentProps<'input'> & { id: string; label: string; error?: string };
function dateInput(event: React.ChangeEvent<HTMLInputElement>, civil: boolean) {
  const raw = event.currentTarget.value;
  const digits = raw.replaceAll('/', '');
  if (!/^[\d/]*$/.test(raw) || digits.length > (civil ? 8 : 6)) return;
  const formatted =
    civil && digits.length > 4
      ? `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`
      : digits.length > 2
        ? `${digits.slice(0, 2)}/${digits.slice(2)}`
        : digits;
  if (formatted !== raw) event.currentTarget.value = formatted;
}
function Field({
  id,
  label,
  help,
  hideHelp = false,
  error,
  children,
}: {
  id: string;
  label: string;
  help: string;
  hideHelp?: boolean;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      <p id={`${id}-help`} className={hideHelp ? 'sr-only' : 'field-help'}>
        {help}
      </p>
      {error && (
        <p id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
export function MoneyField({ id, label, error, ...props }: FieldProps) {
  return (
    <Field
      id={id}
      label={label}
      error={error}
      hideHelp
      help="Use reais e centavos, por exemplo 1.234,56."
    >
      <input
        placeholder="0,00"
        {...props}
        id={id}
        type="text"
        inputMode="decimal"
        maxLength={32}
        aria-invalid={!!error}
        aria-describedby={`${id}-help${error ? ` ${id}-error` : ''}`}
      />
    </Field>
  );
}
export function CivilDateField({ id, label, error, ...props }: FieldProps) {
  return (
    <Field
      id={id}
      label={label}
      error={error}
      help="Formato dd/MM/aaaa. A data não inclui horário."
      hideHelp
    >
      <input
        {...props}
        id={id}
        type="text"
        inputMode="numeric"
        maxLength={10}
        placeholder="dd/MM/aaaa"
        onChange={(event) => {
          dateInput(event, true);
          props.onChange?.(event);
        }}
        aria-invalid={!!error}
        aria-describedby={`${id}-help${error ? ` ${id}-error` : ''}`}
      />
    </Field>
  );
}
export function PeriodField({ id, label, error, ...props }: FieldProps) {
  return (
    <Field id={id} label={label} error={error} hideHelp help="Formato MM/aaaa.">
      <input
        {...props}
        id={id}
        type="text"
        inputMode="numeric"
        maxLength={7}
        placeholder="MM/aaaa"
        onChange={(event) => {
          dateInput(event, false);
          props.onChange?.(event);
        }}
        aria-invalid={!!error}
        aria-describedby={`${id}-help${error ? ` ${id}-error` : ''}`}
      />
    </Field>
  );
}
export function ResponsibilityField({
  id,
  names,
  error,
  ...props
}: Omit<React.ComponentProps<'select'>, 'children'> & {
  id: string;
  names: [string, string];
  error?: string;
}) {
  return (
    <Field
      id={id}
      label="Responsabilidade"
      help="Define quem contribui; não registra pagamento."
      error={error}
    >
      <select
        {...props}
        id={id}
        aria-invalid={!!error}
        aria-describedby={`${id}-help${error ? ` ${id}-error` : ''}`}
      >
        <option value="proportional">Proporcional às rendas confirmadas</option>
        <option value="equal">Metade para cada integrante</option>
        <option value="personal_a">Pessoal de {names[0]}</option>
        <option value="personal_b">Pessoal de {names[1]}</option>
        <option value="manual">Valores definidos por nós</option>
      </select>
    </Field>
  );
}
export function MoneyValue({
  cents,
  currency = 'BRL',
}: {
  cents: string | null;
  currency?: string;
}) {
  const hidden = useContext(HiddenValues);
  const displayed =
    hidden && cents !== null
      ? 'Valor oculto'
      : formatBRL(cents).replace('R$', currency === 'BRL' ? 'R$' : currency);
  return (
    <span className="money" data-extended={displayed.length > 16 ? true : undefined}>
      {displayed}
    </span>
  );
}
export function BasisPointsValue({ points }: { points: string | null }) {
  const hidden = useContext(HiddenValues);
  if (points === null) return 'Não calculável';
  if (hidden) return 'Valor oculto';
  const value = BigInt(points);
  return `${(value / 100n).toLocaleString('pt-BR')},${String(value % 100n).padStart(2, '0')}%`;
}
export function AllocationSummary({
  total,
  shares,
  names,
}: {
  total: string;
  shares: [string, string];
  names: [string, string];
}) {
  if (BigInt(shares[0]) + BigInt(shares[1]) !== BigInt(total))
    return <p role="alert">Rateio não confirmado. Revise os valores.</p>;
  return (
    <div className="allocation-summary">
      <h3>Resumo de responsabilidade</h3>
      <dl>
        <div>
          <dt>Total</dt>
          <dd>
            <MoneyValue cents={total} />
          </dd>
        </div>
        {shares.map((share, index) => (
          <div key={index}>
            <dt>{names[index]}</dt>
            <dd>
              <MoneyValue cents={share} />
            </dd>
          </div>
        ))}
      </dl>
      <p>Responsabilidade não comprova que houve pagamento.</p>
    </div>
  );
}
