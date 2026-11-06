import { accessPage } from '@/server/auth/access';
import { acceptPolicy } from './actions';

export default async function Onboarding({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  await accessPage(false);
  const { error } = await searchParams;
  return (
    <main>
      <h1>Antes de compartilhar</h1>
      <section>
        <h2>Visibilidade do orçamento</h2>
        <p>
          Os dois integrantes visualizam todos os dados adicionados à família. Uma despesa pessoal
          define quem deve contribuir; ela continua visível para ambos.
        </p>
        {error && (
          <p role="alert">Não foi possível registrar o aceite. Recarregue e tente novamente.</p>
        )}
        <form action={acceptPolicy}>
          <label>
            <input type="checkbox" name="accept" value="yes" required /> Li e aceito essa política
            de compartilhamento.
          </label>
          <button>Confirmar e proteger acesso</button>
        </form>
        <form action="/auth/logout" method="post">
          <button>Sair</button>
        </form>
      </section>
    </main>
  );
}
