import { PrivateLink as Link } from '@/components/private-link';
import { privatePage } from '@/server/auth/access';
export default async function PrivateHome() {
  await privatePage();
  return (
    <div>
      <section>
        <h2>Seu espaço está protegido</h2>
        <p>
          Prepare seu espaço e confirme seus registros para acompanhar o orçamento. Valores ausentes
          continuam identificados, sem estimativas apresentadas como fatos.
        </p>
        <Link className="action-link" href="/onboarding">
          Continuar configuração
        </Link>
        <p>
          <Link href="/settings/security">Gerenciar autenticador</Link>
        </p>
      </section>
    </div>
  );
}
