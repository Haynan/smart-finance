import { PrivateLink as Link } from '@/components/private-link';
import { privatePage } from '@/server/auth/access';
import { shellQuery } from '@/domain/navigation';
export default async function PrivateHome({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await privatePage();
  const shell = shellQuery(await searchParams);
  const context = shell ? `?${shell}` : '';
  return (
    <div className="stack">
      <header className="page-title">
        <h2>Suas finanças, com clareza</h2>
        <p>Confira os registros do casal e mantenha cada decisão financeira rastreável.</p>
      </header>
      <nav className="summary-grid" aria-label="Atalhos financeiros">
        <section className="surface stack">
          <h3>Movimentos de caixa</h3>
          <p>Revise origens, classificações e possíveis coincidências.</p>
          <Link className="action-link" href={`/app/lancamentos${context}`}>
            Revisar lançamentos
          </Link>
        </section>
        <section className="surface stack">
          <h3>Compras e responsabilidade</h3>
          <p>Consulte compromissos por competência, sem confundir consumo com pagamento.</p>
          <Link className="action-link" href={`/app/compromissos${context}`}>
            Consultar compromissos
          </Link>
        </section>
        <section className="surface stack">
          <h3>Acerto do casal</h3>
          <p>Confira créditos confirmados e provisórios e a memória dos pagamentos.</p>
          <Link className="action-link" href={`/app/acerto${context}`}>
            Consultar acerto
          </Link>
        </section>
      </nav>
      <section className="section-group">
        <h3>Seu espaço está protegido</h3>
        <p>Use somente dados sintéticos. Valores ausentes permanecem identificados.</p>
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
