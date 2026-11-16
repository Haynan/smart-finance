import { expect, it, vi } from 'vitest';
vi.mock('next/font/local', () => ({ default: () => ({ variable: 'font-mulish' }) }));

it('configura a janela instalada com tema escuro e viewport até as bordas sem bloquear zoom', async () => {
  const layout = await import('@/app/layout');
  expect(layout.viewport).toMatchObject({
    width: 'device-width',
    initialScale: 1,
    viewportFit: 'cover',
    themeColor: '#0c0a09',
    colorScheme: 'dark',
  });
  expect(layout.viewport).not.toHaveProperty('userScalable', false);
  expect(layout.metadata.appleWebApp).toEqual({
    capable: true,
    title: 'Finanças do Casal',
    statusBarStyle: 'black-translucent',
  });
});
