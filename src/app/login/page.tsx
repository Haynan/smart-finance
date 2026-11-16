import { ContentPanel, PageHeader } from '@/components/page-layout';
import { Button } from '@/components/ui/button';
import { signInGoogle } from './actions';

export default async function Login({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const query = await searchParams;
  return (
    <main className="public-page stack">
      <p className="public-brand">Finanças do Casal</p>
      <PageHeader title="Seu orçamento, compartilhado com cuidado." />
      <ContentPanel title="Entrar no espaço do casal" className="auth-card">
        <p>Entre com Google e confirme o autenticador de duas etapas.</p>
        {query.error && (
          <p role="alert">
            Não foi possível concluir a entrada. Confira sua conta ou tente novamente.
          </p>
        )}
        <form action={signInGoogle}>
          <Button type="submit">Entrar com Google</Button>
        </form>
        <p>Somente dados sintéticos. Nenhuma conta pessoal conectada.</p>
      </ContentPanel>
      <details className="disclosure">
        <summary>Abrir pela tela inicial</summary>
        <div className="stack">
          <p>
            No Chrome ou Edge, use o menu do navegador e escolha instalar este aplicativo. No
            iPhone/iPad, abra no Safari, toque em Compartilhar e em Adicionar à Tela de Início.
          </p>
          <p>
            A instalação não permite consultar dados financeiros nem salvar alterações sem rede. A
            tela offline é genérica.
          </p>
        </div>
      </details>
    </main>
  );
}
