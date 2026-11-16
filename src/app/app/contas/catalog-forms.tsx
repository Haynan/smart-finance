'use client';
import { Button } from '@/components/ui/button';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import { accountFields, categoryFields } from '@/domain/manual-fields';
import { accountSchema, categorySchema } from '@/domain/manual-entry';
import type { ManualCatalog } from '@/server/manual-catalog';
import { accountTypeLabels, categoryKindLabels } from '@/components/manual-summary';
import { createManualAccount, createCategory, setCategoryArchived } from './actions';

export function AccountForm({ members }: Pick<ManualCatalog, 'members'>) {
  const router = useRouter();
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [message, setMessage] = useState('');
  const form = useForm<z.input<typeof accountFields>, unknown, z.output<typeof accountFields>>({
    resolver: zodResolver(accountFields),
    defaultValues: { name: '', type: 'BANK', ownership: 'INDIVIDUAL', ownerId: '', reason: '' },
  });
  const ownership = useWatch({ control: form.control, name: 'ownership' });
  const errors = form.formState.errors;
  return (
    <form
      className="form-panel"
      aria-label="Nova conta manual"
      method="post"
      noValidate
      onSubmit={form.handleSubmit(async (values) => {
        setMessage('');
        try {
          const result = await createManualAccount({
            payload: accountSchema.parse(values),
            reason: values.reason,
            key,
          });
          setMessage(result.ok ? 'Conta criada.' : result.message);
          if (result.ok) {
            setKey(crypto.randomUUID());
            form.reset();
            router.refresh();
          }
        } catch {
          setMessage(
            'Resultado não confirmado. Tente novamente com estes dados; confira o histórico antes de iniciar outro cadastro.',
          );
        }
      })}
    >
      <h3>Nova conta manual</h3>
      {message && <p role="alert">{message}</p>}
      <fieldset
        className="form-fields"
        disabled={!form.formState.isReady || form.formState.isSubmitting}
      >
        {(
          [
            { name: 'name', label: 'Nome da conta', max: 100 },
            { name: 'reason', label: 'Motivo do cadastro', max: 500 },
          ] as const
        ).map(({ name, label, max }) => (
          <div className="field" key={name}>
            <label htmlFor={`account-${name}`}>{label}</label>
            <input
              id={`account-${name}`}
              maxLength={max}
              {...form.register(name)}
              aria-invalid={!!errors[name]}
              aria-describedby={`account-${name}-error`}
            />
            <p id={`account-${name}-error`} role={errors[name] ? 'alert' : undefined}>
              {errors[name]?.message}
            </p>
          </div>
        ))}
        <div className="field">
          <label htmlFor="account-type">Tipo da conta</label>
          <select id="account-type" {...form.register('type')}>
            {Object.entries(accountTypeLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="account-ownership">Titularidade</label>
          <select
            id="account-ownership"
            {...form.register('ownership', { onChange: () => form.setValue('ownerId', '') })}
          >
            <option value="INDIVIDUAL">Individual</option>
            <option value="JOINT">Conjunta</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="account-owner">Titular da conta</label>
          <select
            id="account-owner"
            disabled={ownership === 'JOINT'}
            {...form.register('ownerId')}
            aria-invalid={!!errors.ownerId}
            aria-describedby="account-owner-error"
          >
            <option value="">
              {ownership === 'JOINT' ? 'Sem titular único' : 'Escolha o titular'}
            </option>
            {ownership !== 'JOINT' &&
              members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
          </select>
          <p id="account-owner-error" role={errors.ownerId ? 'alert' : undefined}>
            {errors.ownerId?.message}
          </p>
        </div>
        <Button type="submit">
          {form.formState.isSubmitting ? 'Criando conta…' : 'Criar conta'}
        </Button>
      </fieldset>
    </form>
  );
}
export function CategoryForm() {
  const router = useRouter();
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [message, setMessage] = useState('');
  const form = useForm<z.input<typeof categoryFields>, unknown, z.output<typeof categoryFields>>({
    resolver: zodResolver(categoryFields),
    defaultValues: { name: '', kind: 'CONSUMPTION', reason: '' },
  });
  const errors = form.formState.errors;
  return (
    <form
      className="form-panel"
      aria-label="Nova categoria"
      method="post"
      noValidate
      onSubmit={form.handleSubmit(async (values) => {
        setMessage('');
        try {
          const result = await createCategory({
            payload: categorySchema.parse(values),
            reason: values.reason,
            key,
          });
          setMessage(result.ok ? 'Categoria criada.' : result.message);
          if (result.ok) {
            setKey(crypto.randomUUID());
            form.reset();
            router.refresh();
          }
        } catch {
          setMessage(
            'Resultado não confirmado. Tente novamente com estes dados; confira o histórico antes de iniciar outro cadastro.',
          );
        }
      })}
    >
      <h3>Nova categoria</h3>
      {message && <p role="alert">{message}</p>}
      <fieldset
        className="form-fields"
        disabled={!form.formState.isReady || form.formState.isSubmitting}
      >
        {(
          [
            { name: 'name', label: 'Nome da categoria', max: 100 },
            { name: 'reason', label: 'Motivo do cadastro', max: 500 },
          ] as const
        ).map(({ name, label, max }) => (
          <div className="field" key={name}>
            <label htmlFor={`category-${name}`}>{label}</label>
            <input
              id={`category-${name}`}
              maxLength={max}
              {...form.register(name)}
              aria-invalid={!!errors[name]}
              aria-describedby={`category-${name}-error`}
            />
            <p id={`category-${name}-error`} role={errors[name] ? 'alert' : undefined}>
              {errors[name]?.message}
            </p>
          </div>
        ))}
        <div className="field">
          <label htmlFor="category-kind">Grupo da categoria</label>
          <select id="category-kind" {...form.register('kind')}>
            {Object.entries(categoryKindLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit">
          {form.formState.isSubmitting ? 'Criando categoria…' : 'Criar categoria'}
        </Button>
      </fieldset>
    </form>
  );
}
export function CategoryToggle({ category }: { category: ManualCatalog['categories'][number] }) {
  const router = useRouter();
  const [key] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const action = category.archived ? 'Reativar' : 'Arquivar';
  return (
    <>
      <Button
        variant="outline"
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError('');
          try {
            const result = await setCategoryArchived({
              id: category.id,
              archived: !category.archived,
              version: category.version,
              key,
              reason: `${action} categoria manual: ${category.name}`,
            });
            if (result.ok) router.refresh();
            else setError(result.message);
          } catch {
            setError('Resultado não confirmado. Tente novamente antes de iniciar outra alteração.');
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? 'Alterando…' : `${action} ${category.name}`}
      </Button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
