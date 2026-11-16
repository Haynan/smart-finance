import { ContentPanel, PageHeader } from '@/components/page-layout';
import { Button } from '@/components/ui/button';
import { env } from '@/lib/env/server';

export default function Home() {
  return (
    <main className="public-page stack">
      <p className="public-brand">Finanças do Casal</p>
      <PageHeader title="Um começo para organizar a vida a dois." />
      <ContentPanel title="Ambiente de desenvolvimento">
        <p>Esta versão usa somente dados sintéticos. Nenhuma conta pessoal está conectada.</p>
        <p>
          {env.PLUGGY_MODE === 'mock'
            ? 'A integração bancária está simulada.'
            : 'A integração usa dados de teste do sandbox.'}
        </p>
        <p>Consulte os registros e prepare seu espaço com uma conta autorizada.</p>
        <div className="page-actions">
          <Button asChild>
            <a href="/login">Entrar no espaço do casal</a>
          </Button>
        </div>
      </ContentPanel>
    </main>
  );
}
