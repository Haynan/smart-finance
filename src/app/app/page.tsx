import { PrivateLink as Link } from '@/components/private-link';
import { privatePage } from '@/server/auth/access';
import { shellQuery } from '@/domain/navigation';
import { PageHeader, ContentPanel } from '@/components/page-layout';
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
      <PageHeader title="Suas finanças, com clareza" />
      <nav className="summary-grid" aria-label="Atalhos financeiros">
        <ContentPanel title="Movimentos de caixa" description="Revise lançamentos e origens.">
          <Link className="action-link" href={`/app/lancamentos${context}`}>
            Revisar lançamentos
          </Link>
        </ContentPanel>
        <ContentPanel
          title="Compras e responsabilidade"
          description="Consulte compras por competência."
        >
          <Link className="action-link" href={`/app/compromissos${context}`}>
            Consultar compromissos
          </Link>
        </ContentPanel>
        <ContentPanel title="Acerto do casal" description="Confira créditos e pagamentos.">
          <Link className="action-link" href={`/app/acerto${context}`}>
            Consultar acerto
          </Link>
        </ContentPanel>
      </nav>
      <ContentPanel
        title="Seu espaço está protegido"
        description="Use somente dados sintéticos. Valores ausentes permanecem identificados."
      >
        <Link className="action-link" href="/onboarding">
          Continuar configuração
        </Link>
        <p>
          <Link href="/settings/security">Gerenciar autenticador</Link>
        </p>
      </ContentPanel>
    </div>
  );
}
