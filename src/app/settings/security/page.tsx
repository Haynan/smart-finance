import { PageHeader } from '@/components/page-layout';
import { Icon } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import Link from 'next/link';
import { accessPage } from '@/server/auth/access';
import { Mfa } from './totp';
import { HouseholdForm } from './household-form';

export default async function SecurityPage() {
  const { client, claims, membership } = await accessPage(false);
  const household =
    claims.aal === 'aal2'
      ? (
          await client
            .from('households')
            .select('name,version')
            .eq('id', membership.household_id!)
            .single()
        ).data
      : null;
  return (
    <main className="public-page stack">
      <p className="public-brand">Finanças do Casal</p>
      <PageHeader title="Segurança da conta" />
      <Mfa />
      {household && (
        <HouseholdForm
          name={household.name}
          version={household.version}
          idempotencyKey={crypto.randomUUID()}
        />
      )}
      <p>
        Perdeu o autenticador? Solicite recuperação administrativa. Não há recuperação automática
        por e-mail.
      </p>
      <Link href="/onboarding">Política de compartilhamento</Link>
      <form className="form-panel" action="/auth/logout" method="post">
        <Button size="icon" aria-label="Sair" title="Sair">
          <Icon name="logout" />
        </Button>
      </form>
    </main>
  );
}
