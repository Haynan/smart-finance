import type { Metadata } from 'next';
import { connection } from 'next/server';
import './globals.css';
import { PwaRuntime } from '@/components/pwa-runtime';

export const metadata: Metadata = {
  title: 'Finanças do Casal',
  description: 'Orçamento doméstico privado. Ambiente inicial com dados sintéticos.',
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // CSP usa nonce novo por resposta, inclusive nas páginas públicas.
  await connection();
  return (
    <html lang="pt-BR">
      <body>
        <PwaRuntime>{children}</PwaRuntime>
      </body>
    </html>
  );
}
