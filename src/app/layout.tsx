import type { Metadata, Viewport } from 'next';
import { connection } from 'next/server';
import localFont from 'next/font/local';
import './globals.css';
import { PwaRuntime } from '@/components/pwa-runtime';

const mulish = localFont({
  src: './fonts/Mulish-Variable.ttf',
  weight: '200 900',
  style: 'normal',
  display: 'swap',
  variable: '--font-mulish',
});

export const metadata: Metadata = {
  title: 'Finanças do Casal',
  description: 'Orçamento doméstico privado. Ambiente inicial com dados sintéticos.',
  appleWebApp: {
    capable: true,
    title: 'Finanças do Casal',
    statusBarStyle: 'black-translucent',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#0c0a09',
  colorScheme: 'dark',
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // CSP usa nonce novo por resposta, inclusive nas páginas públicas.
  await connection();
  return (
    <html lang="pt-BR" className={`${mulish.variable} dark`}>
      <body>
        <PwaRuntime>{children}</PwaRuntime>
      </body>
    </html>
  );
}
