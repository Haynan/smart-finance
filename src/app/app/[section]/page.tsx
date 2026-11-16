import { PageHeader } from '@/components/page-layout';
import { notFound } from 'next/navigation';
import { PrivateLink as Link } from '@/components/private-link';
import { navigation } from '@/components/navigation';
import { privatePage } from '@/server/auth/access';

export default async function Section({ params }: { params: Promise<{ section: string }> }) {
  await privatePage();
  const { section } = await params;
  if (!navigation.some((n) => n.slug === section)) notFound();
  return (
    <section className="section-group stack">
      <PageHeader
        title={
          section === 'configuracoes' ? 'Prepare seu espaço' : 'Ainda não há dados confirmados'
        }
      />
      <p>
        {section === 'configuracoes'
          ? 'Conclua a configuração inicial e confira a segurança da sua conta.'
          : 'Nenhum dado financeiro foi confirmado. Você pode continuar a configuração inicial.'}
      </p>
      <Link
        className="action-link"
        href={section === 'configuracoes' ? '/settings/security' : '/onboarding'}
      >
        {section === 'configuracoes' ? 'Segurança da conta' : 'Configurar espaço'}
      </Link>
    </section>
  );
}
