import { accessPage } from '@/server/auth/access';
import { redirect } from 'next/navigation';

export default async function PrivateHome() {
  const { membership } = await accessPage();
  if (
    !membership.shared_policy_accepted_at ||
    membership.accepted_policy_version !== membership.shared_policy_version
  )
    redirect('/onboarding');
  return (
    <main>
      <p className="eyebrow">Finanças do Casal</p>
      <h1>Olá, {membership.display_name}.</h1>
      <section>
        <h2>Seu espaço está protegido</h2>
        <p>
          Os recursos financeiros serão disponibilizados nas próximas sprints. Os dados deste
          ambiente são sintéticos.
        </p>
        <a href="/settings/security">Gerenciar autenticador</a>
        <form action="/auth/logout" method="post">
          <button>Sair</button>
        </form>
      </section>
    </main>
  );
}
