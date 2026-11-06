import { test, expect } from '@playwright/test';
test('CSP protege scripts e frames sem bloquear o Next', async ({ page, request }) => {
  const first = await request.get('/login');
  const csp = first.headers()['content-security-policy'];
  expect(csp).toContain("frame-ancestors 'none'");
  const nonce = csp.match(/'nonce-([^']+)'/)?.[1];
  expect(nonce).toBeTruthy();
  expect(await first.text()).toContain(`nonce="${nonce}"`);
  const second = await request.get('/login');
  expect(second.headers()['content-security-policy']).not.toBe(csp);
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && /content security policy/i.test(m.text())) errors.push('CSP');
  });
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Entrar com Google' })).toBeVisible();
  expect(errors).toEqual([]);
});
