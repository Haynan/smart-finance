import { signInGoogle } from './actions';

export default async function Login({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const query = await searchParams;
  return (
    <main>
      <p className="eyebrow">Finanças do Casal</p>
      <h1>Seu orçamento, compartilhado com cuidado.</h1>
      <section>
        <h2>Entrar no espaço do casal</h2>
        <p>
          Use sua conta Google autorizada. O acesso financeiro exige um autenticador de duas etapas.
        </p>
        {query.error && (
          <p role="alert">
            Não foi possível concluir a entrada. Confira sua conta ou tente novamente.
          </p>
        )}
        <form action={signInGoogle}>
          <button type="submit">Entrar com Google</button>
        </form>
        <p>Ambiente inicial com dados sintéticos. Nenhuma conta bancária pessoal conectada.</p>
      </section>
    </main>
  );
}
