import { Button } from '@/components/ui/button';
import { accessPage } from '@/server/auth/access';
import { acceptPolicy } from './actions';
import Link from 'next/link';
import { PreparationForm } from './preparation-form';
import { formatBRL } from '@/domain/money/format';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';
import { onboardingSteps } from '@/domain/onboarding';

export default async function Onboarding({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { client, claims, membership } = await accessPage(false);
  const accepted =
    !!membership.shared_policy_accepted_at &&
    membership.accepted_policy_version === membership.shared_policy_version;
  const protectedAccess = claims.aal === 'aal2';
  const response =
    protectedAccess && accepted
      ? await client
          .from('my_onboarding')
          .select('*')
          .eq('member_id', membership.member_id!)
          .maybeSingle()
      : null;
  const draft = response?.data;
  const step = onboardingSteps.find((value) => value === draft?.step) ?? 'profile';
  const { error } = await searchParams;
  return (
    <main className="onboarding">
      <h1 className="page-title">Antes de compartilhar</h1>
      <section className="section-group stack">
        <h2 className="page-title">Perfil do integrante</h2>
        <p>{membership.display_name}</p>
        <p>
          O perfil pertence à sua identidade autorizada. Você poderá revisar o nome ao preparar seu
          espaço.
        </p>
      </section>
      <section className="section-group stack">
        <h2>Visibilidade do orçamento</h2>
        <p>
          Os dois integrantes visualizam todos os dados adicionados à família. Uma despesa pessoal
          define quem deve contribuir; ela continua visível para ambos.
        </p>
        {error && (
          <p role="alert">Não foi possível registrar o aceite. Recarregue e tente novamente.</p>
        )}
        <form className="form-panel" action={acceptPolicy}>
          <label>
            <input type="checkbox" name="accept" value="yes" required /> Li e aceito essa política
            de compartilhamento.
          </label>
          <Button>Confirmar e proteger acesso</Button>
        </form>
        <form className="form-panel" action="/auth/logout" method="post">
          <Button>Sair</Button>
        </form>
      </section>
      <section className="section-group stack">
        <h2>Proteção com MFA</h2>
        <p>
          Compartilhamento: {accepted ? 'aceito' : 'aceite pendente'}. MFA:{' '}
          {protectedAccess ? 'verificado nesta sessão' : 'verificação pendente'}.
        </p>
        <Link className="action-link" href="/settings/security">
          Configurar ou verificar MFA
        </Link>
      </section>
      {protectedAccess &&
        accepted &&
        (response?.error ? (
          <p role="alert">Não foi possível retomar a preparação. Recarregue a página.</p>
        ) : (
          <PreparationForm
            initial={{
              name: membership.display_name ?? '',
              income:
                draft?.income_cents != null
                  ? formatBRL(draft.income_cents).replace(/^R\$\s*/, '')
                  : '',
              period: draft?.income_period ? formatPeriod(draft.income_period.slice(0, 7)) : '',
              cutoff: draft?.cutoff ? formatCivil(draft.cutoff) : '',
            }}
            initialStep={step}
            version={draft?.version ?? 0}
            idempotencyKey={crypto.randomUUID()}
          />
        ))}
    </main>
  );
}
