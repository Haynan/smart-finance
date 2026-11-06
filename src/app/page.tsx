import { env } from '@/lib/env/server';

export default function Home() {
  return (
    <main>
      <p className="eyebrow">Finanças do Casal</p>
      <h1>Um começo para organizar a vida a dois.</h1>
      <section aria-labelledby="environment-title">
        <h2 id="environment-title">Ambiente de desenvolvimento</h2>
        <p>Esta versão usa somente dados sintéticos. Nenhuma conta pessoal está conectada.</p>
        <p>
          {env.PLUGGY_MODE === 'mock'
            ? 'A integração bancária está simulada.'
            : 'A integração usa dados de teste do sandbox.'}
        </p>
        <p>Os recursos financeiros serão disponibilizados nas próximas etapas.</p>
      </section>
    </main>
  );
}
