import { Button } from '@/components/ui/button';
import { signInGoogle } from './actions';

export default async function Login({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const query = await searchParams;
  return (
    <main className="stack mx-auto w-full max-w-3xl px-4 py-8">
      <p className="eyebrow">Finanças do Casal</p>
      <h1 className="page-title">Seu orçamento, compartilhado com cuidado.</h1>
      <section className="surface stack">
        <h2 className="page-title">Entrar no espaço do casal</h2>
        <p>
          Use sua conta Google autorizada. O acesso financeiro exige um autenticador de duas etapas.
        </p>
        {query.error && (
          <p role="alert">
            Não foi possível concluir a entrada. Confira sua conta ou tente novamente.
          </p>
        )}
        <form className="form-panel" action={signInGoogle}>
          <Button type="submit">Entrar com Google</Button>
        </form>
        <p>Ambiente inicial com dados sintéticos. Nenhuma conta bancária pessoal conectada.</p>
      </section>
      <section className="section-group stack">
        <h2>Abrir pela tela inicial</h2>
        <p>
          No Chrome ou Edge, use o menu do navegador e escolha instalar este aplicativo. No
          iPhone/iPad, abra no Safari, toque em Compartilhar e em Adicionar à Tela de Início.
        </p>
        <p>
          A instalação não permite consultar dados financeiros nem salvar alterações sem rede. A
          tela offline é genérica.
        </p>
      </section>
    </main>
  );
}
