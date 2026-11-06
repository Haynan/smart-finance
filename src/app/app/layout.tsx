import { privatePage } from '@/server/auth/access';
import { env } from '@/lib/env/server';
import { AppShell } from '@/components/app-shell';

export default async function PrivateLayout({ children }: { children: React.ReactNode }) {
  const { membership } = await privatePage();
  const period = new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric',
    month: '2-digit',
    timeZone: 'America/Fortaleza',
  }).format(new Date());
  return (
    <AppShell
      displayName={membership.display_name ?? 'Integrante'}
      period={period}
      synthetic={env.APP_ENV !== 'production'}
    >
      {children}
    </AppShell>
  );
}
