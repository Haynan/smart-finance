import { notFound } from 'next/navigation';
import Link from 'next/link';
import { z } from 'zod';
import { privatePage } from '@/server/auth/access';
import { auditReturn } from '@/domain/audit';
import type { Json } from '@/server/db/database.types';
import { incomeDataSchema, incomeSchema } from '@/domain/money/income';
import { formatPeriod } from '@/domain/dates/civil';
import { MoneyValue } from '@/components/financial-fields';

function name(value: Json | undefined) {
  if (value && typeof value === 'object' && !Array.isArray(value) && typeof value.name === 'string')
    return value.name;
  return 'Não disponível';
}
export default async function AuditDetail({
  params,
  searchParams,
}: {
  params: Promise<{ eventId: string }>;
  searchParams: Promise<{ voltar?: string | string[] }>;
}) {
  const { client, membership } = await privatePage();
  const { eventId } = await params;
  if (!z.uuid().safeParse(eventId).success) notFound();
  const { data, error } = await client
    .from('audit_events')
    .select('action,changes,reason,created_at,reverses')
    .eq('household_id', membership.household_id)
    .eq('id', eventId)
    .maybeSingle();
  if (error) throw new Error('HISTORY_UNAVAILABLE');
  if (!data) notFound();
  const changes =
    data.changes && typeof data.changes === 'object' && !Array.isArray(data.changes)
      ? data.changes
      : {};
  const incomeAfter = incomeDataSchema.safeParse(changes.after);
  const incomeBefore = z
    .object({ cents: incomeSchema.shape.cents.nullable() })
    .safeParse(changes.before);
  const person =
    data.action === 'income.confirm' && incomeAfter.success
      ? await client
          .from('household_members')
          .select('profiles!household_members_user_id_fkey(display_name)')
          .eq('household_id', membership.household_id)
          .eq('id', incomeAfter.data.memberId)
          .maybeSingle()
      : null;
  return (
    <section>
      <h2>Detalhe da alteração</h2>
      <p>
        Registrada em{' '}
        {new Intl.DateTimeFormat('pt-BR', {
          dateStyle: 'short',
          timeStyle: 'short',
          timeZone: 'America/Fortaleza',
        }).format(new Date(data.created_at))}{' '}
        (Fortaleza).
      </p>
      <p>Motivo: {data.reason}</p>
      {data.reverses && (
        <p>Esta alteração reverte um evento anterior. O histórico original foi preservado.</p>
      )}
      {data.action === 'household.rename' ? (
        <dl>
          <dt>Nome anterior</dt>
          <dd>{name(changes.before)}</dd>
          <dt>Nome depois da alteração</dt>
          <dd>{name(changes.after)}</dd>
        </dl>
      ) : data.action === 'sharing.accept' ? (
        <p>O integrante confirmou a política de compartilhamento da família.</p>
      ) : data.action === 'income.confirm' ? (
        incomeAfter.success && incomeBefore.success ? (
          <dl>
            <dt>Integrante</dt>
            <dd>{person?.data?.profiles.display_name ?? 'Não disponível'}</dd>
            <dt>Competência</dt>
            <dd>{formatPeriod(incomeAfter.data.period.slice(0, 7))}</dd>
            <dt>Renda anterior</dt>
            <dd>
              <MoneyValue cents={incomeBefore.data.cents} />
            </dd>
            <dt>Renda confirmada após a alteração</dt>
            <dd data-testid="income-after">
              <MoneyValue cents={incomeAfter.data.cents} />
            </dd>
          </dl>
        ) : (
          <p role="alert">Não foi possível ler os valores desta alteração.</p>
        )
      ) : (
        <p>Alteração registrada no histórico da família.</p>
      )}
      <Link className="action-link" href={auditReturn((await searchParams).voltar)}>
        Voltar ao histórico
      </Link>
    </section>
  );
}
