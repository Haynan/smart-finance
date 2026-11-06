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
    <main>
      <h1>Segurança da conta</h1>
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
      <form action="/auth/logout" method="post">
        <button>Sair</button>
      </form>
    </main>
  );
}
