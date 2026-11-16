import { env } from '@/lib/env/server';

export default function Home() {
  return (
    <main className="stack mx-auto w-full max-w-3xl px-4 py-8">
      <p className="eyebrow">Finanças do Casal</p>
      <h1 className="page-title">Um começo para organizar a vida a dois.</h1>
      <section className="surface stack" aria-labelledby="environment-title">
        <h2 id="environment-title">Ambiente de desenvolvimento</h2>
        <p>Esta versão usa somente dados sintéticos. Nenhuma conta pessoal está conectada.</p>
        <p>
          {env.PLUGGY_MODE === 'mock'
            ? 'A integração bancária está simulada.'
            : 'A integração usa dados de teste do sandbox.'}
        </p>
        <p>Consulte os registros e prepare seu espaço com uma conta autorizada.</p>
        <a className="action-link" href="/login">
          Entrar no espaço do casal
        </a>
      </section>
    </main>
  );
}
