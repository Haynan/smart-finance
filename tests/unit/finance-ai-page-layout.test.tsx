// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { PageHeader, ContentPanel } from '@/components/page-layout';
import { readFileSync } from 'node:fs';

afterEach(cleanup);

it('separa o h1 da página e o h2 nomeado do painel, mantendo ações e conteúdo', () => {
  render(
    <>
      <PageHeader
        title="Lançamentos"
        description="Revisão sintética"
        actions={<button>Novo lançamento</button>}
      />
      <ContentPanel
        title="Movimentos"
        description="Histórico preservado"
        flush
        actions={<button>Filtrar</button>}
      >
        <p>Registro sintético</p>
      </ContentPanel>
    </>,
  );
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Lançamentos');
  const panel = screen.getByRole('region', { name: 'Movimentos' });
  expect(panel).toHaveAttribute('data-flush', 'true');
  expect(within(panel).getByRole('heading', { level: 2 })).toHaveTextContent('Movimentos');
  expect(within(panel).getByRole('button')).toHaveTextContent('Filtrar');
  expect(screen.getByText('Registro sintético')).toBeVisible();
});

it('não cria cabeçalho vazio e atribui IDs diferentes a painéis com o mesmo título', () => {
  render(
    <>
      <ContentPanel>
        <p>Conteúdo sem título adicional</p>
      </ContentPanel>
      <ContentPanel title="Histórico">Primeiro</ContentPanel>
      <ContentPanel title="Histórico">Segundo</ContentPanel>
    </>,
  );
  expect(
    screen.getByText('Conteúdo sem título adicional').closest('section')!.querySelector('header'),
  ).toBeNull();
  const panels = screen.getAllByRole('region', { name: 'Histórico' });
  expect(panels[0].getAttribute('aria-labelledby')).not.toBe(
    panels[1].getAttribute('aria-labelledby'),
  );
});

it('mantém contraste de texto, ação, foco e borda essencial sobre as superfícies escuras', () => {
  const css = readFileSync('src/app/globals.css', 'utf8');
  const root = css.match(/:root\s*\{([^}]+)\}/)![1];
  const tokens = Object.fromEntries(
    [...root.matchAll(/(--[\w-]+)\s*:\s*(#[\da-f]+);/gi)].map((match) => [match[1], match[2]]),
  );
  const luminance = (hex: string) => {
    const rgb = hex
      .slice(1)
      .match(/../g)!
      .map((value) => parseInt(value, 16) / 255)
      .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  };
  const contrast = (a: string, b: string) =>
    (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
  for (const surface of [
    '--background',
    '--popover',
    '--secondary',
    '--surface-1',
    '--surface-2',
  ]) {
    expect(tokens[surface], `Token ${surface}`).toMatch(/^#[\da-f]{6}$/i);
    for (const text of ['--foreground', '--muted-foreground', '--link'])
      expect(
        contrast(tokens[text], tokens[surface]),
        `${text} em ${surface}`,
      ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(tokens['--input'], tokens[surface]),
      `Borda em ${surface}`,
    ).toBeGreaterThanOrEqual(3);
    expect(
      contrast(tokens['--ring'], tokens[surface]),
      `Foco em ${surface}`,
    ).toBeGreaterThanOrEqual(3);
  }
  expect(contrast(tokens['--primary-foreground'], tokens['--primary'])).toBeGreaterThanOrEqual(4.5);
  expect(css).not.toMatch(/\.workspace-context\s*\{\s*display:\s*none/);
});
