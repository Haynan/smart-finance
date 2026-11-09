import { expect, it } from 'vitest';

it('US-02-01: destinos privados usam a ocultação atual e conservam os demais parâmetros', async () => {
  const { visibilityHref } = await import('@/domain/navigation');
  expect(visibilityHref('/app/acerto?periodo=2044-03&pagina=2#pagamentos', true)).toBe(
    '/app/acerto?periodo=2044-03&pagina=2&ocultar=1#pagamentos',
  );
  expect(visibilityHref('/app?ocultar=1', false)).toBe('/app');
  expect(visibilityHref('/app?ocultar=0', true)).toBe('/app?ocultar=1');
  for (const href of ['https://example.test/app', '//example.test/app', '/application', '/login'])
    expect(visibilityHref(href, true)).toBe(href);
});
