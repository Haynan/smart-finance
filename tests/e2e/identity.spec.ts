import { test, expect } from '@playwright/test';
import { localSession, totp, clearFixtureMfa, browserSession, copyEnrollment } from './local-auth';
import AxeBuilder from '@axe-core/playwright';
import { createClient } from '@supabase/supabase-js';

test('US-01-02: callback inválido e sessão ausente falham fechados', async ({ page, request }) => {
  const external = await request.get('/auth/callback?code=invalid&next=https://evil.invalid');
  expect(external.status()).toBe(400);
  expect(await external.json()).toEqual({ code: 'VALIDATION_ERROR' });
  await page.goto('/auth/callback?code=invalid');
  await expect(page).toHaveURL(/\/login\?error=callback/);
  await page.goto('/settings/security');
  await expect(page).toHaveURL(/\/login\?error=access/);
  await page.goto('/app');
  await expect(page).toHaveURL(/\/login\?error=access/);
  await page.screenshot({ path: 'test-results/sprint01-login.png', fullPage: true });
  expect(
    (await request.post('/auth/logout', { headers: { Origin: 'https://evil.invalid' } })).status(),
  ).toBe(403);
  const auth = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const signup = await auth.auth.signUp({
    email: 'intruso@example.test',
    password: 'synthetic-local-only',
  });
  expect(signup.error).not.toBeNull();
  expect(signup.error?.status).toBe(403);
  expect(signup.data.user).toBeNull();
  const forged = `${Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify({ sub: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', role: 'authenticated', aal: 'aal2', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.invalid`;
  expect(
    (
      await request.get(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/audit_events?select=id`, {
        headers: {
          apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
          Authorization: `Bearer ${forged}`,
        },
      })
    ).status(),
  ).toBe(401);
});

test('US-01-01/03: AAL1 → aceite → TOTP → AAL2 → logout @a11y', async ({ page, context }) => {
  test.setTimeout(60000);
  let pageErrors = 0;
  page.on('pageerror', () => pageErrors++);
  // Vetor RFC 6238, seis últimos dígitos do código de oito dígitos em t=59s.
  expect(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59000)).toBe('287082');
  await clearFixtureMfa();
  const client = await localSession(context);
  const list = await client.auth.mfa.listFactors();
  for (const factor of list.data?.totp ?? []) {
    if (factor.status === 'verified')
      throw new Error(
        'Fixture B já tem MFA; use o reset local protegido antes de repetir esta jornada.',
      );
    await client.auth.mfa.unenroll({ factorId: factor.id });
  }
  await page.goto('/app');
  await expect(page).toHaveURL(/\/settings\/security/);
  for (const width of [320, 360, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
  await page.screenshot({ path: 'test-results/sprint01-seguranca.png', fullPage: true });
  await expect(
    page.getByRole('button', { name: 'Cadastrar autenticador', exact: true }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Política de compartilhamento' }).click();
  await expect(page.getByRole('heading', { name: 'Antes de compartilhar' })).toBeVisible();
  await page.screenshot({ path: 'test-results/sprint01-compartilhamento.png', fullPage: true });
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Confirmar e proteger acesso' }).click();
  await expect(page).toHaveURL(/\/settings\/security/);
  const [enrollResponse] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/factors') && r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Cadastrar autenticador', exact: true }).click(),
  ]);
  expect({
    status: enrollResponse.status(),
    code: (await enrollResponse.json()).code,
  }).toMatchObject({ status: 200 });
  await expect(page.getByTestId('totp-copy')).toBeVisible();
  expect(pageErrors).toBe(0);
  await page.getByRole('button', { name: 'Cancelar cadastro' }).click();
  await expect(page.getByTestId('totp-copy')).toHaveCount(0);
  await page.getByRole('button', { name: 'Cadastrar autenticador', exact: true }).click();
  const secret = await copyEnrollment(page, context);
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations,
  ).toEqual([]);
  await page
    .getByLabel('Código de seis dígitos')
    .fill(totp(secret) === '000000' ? '111111' : '000000');
  await page.getByRole('button', { name: 'Confirmar segundo fator' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByLabel('Código de seis dígitos').fill(totp(secret));
  await page.getByRole('button', { name: 'Confirmar segundo fator' }).click();
  await expect(page).toHaveURL(/\/app$/);
  const verified = browserSession(context);
  const profile = (await verified.from('my_membership').select('display_name').single()).data!;
  await expect(
    page.getByRole('complementary').getByText(profile.display_name, { exact: true }),
  ).toBeVisible();
  const household = (await verified.from('households').select('version').single()).data!;
  const key = crypto.randomUUID();
  const args = {
    p_name: 'Família sintética validada',
    p_reason: 'Prova de concorrência',
    p_version: household.version,
    p_key: key,
  };
  const repeated = await Promise.all([
    verified.rpc('update_household_name', args),
    verified.rpc('update_household_name', args),
  ]);
  expect(repeated[0].error).toBeNull();
  expect(repeated[0].data).toEqual(repeated[1].data);
  expect(repeated[0].data).toMatchObject({ ok: true, version: household.version + 1 });
  const race = await Promise.all(
    ['Primeiro', 'Segundo'].map((p_name) =>
      verified.rpc('update_household_name', {
        ...args,
        p_name,
        p_key: crypto.randomUUID(),
        p_version: household.version + 1,
      }),
    ),
  );
  expect(race.map((r) => r.data.ok).sort()).toEqual([false, true]);
  expect(race.find((r) => !r.data.ok)?.data.code).toBe('VERSION_CONFLICT');
  await page.goto('/settings/security');
  const oldFactorName = await page
    .getByLabel('Autenticador', { exact: true })
    .locator('option')
    .first()
    .textContent();
  await page.getByRole('button', { name: 'Cadastrar substituto' }).click();
  const replacementSecret = await copyEnrollment(page, context);
  const replacementCode = totp(replacementSecret);
  await page.getByLabel('Código de seis dígitos').fill(replacementCode);
  await page.getByRole('button', { name: 'Confirmar segundo fator' }).click();
  await expect(page).toHaveURL(/\/app$/);
  await page.goto('/settings/security');
  await expect(page.getByRole('button', { name: /^Remover Autenticador/ })).toHaveCount(2);
  await page.getByLabel('Autenticador', { exact: true }).selectOption({ label: oldFactorName! });
  await page.getByRole('button', { name: `Remover ${oldFactorName}`, exact: true }).click();
  await expect(page.getByRole('button', { name: /^Remover Autenticador/ })).toHaveCount(0);
  await page.getByLabel('Código de seis dígitos').fill(totp(replacementSecret));
  await page.getByRole('button', { name: 'Confirmar segundo fator' }).click();
  await expect(page).toHaveURL(/\/app$/);
  await page.goto('/settings/security');
  const currentHousehold = (await verified.from('households').select('name').single()).data!;
  await page.getByLabel('Nome', { exact: true }).fill(currentHousehold.name + ' editado');
  await page.getByLabel('Motivo da alteração').fill('Ajuste pela interface');
  await page.getByRole('button', { name: 'Salvar nome' }).click();
  await expect(page.getByRole('heading', { name: 'Nome atualizado' })).toBeVisible();
  await page.getByRole('button', { name: 'Sair', exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/app');
  await expect(page).toHaveURL(/\/login\?error=access/);
  await localSession(context);
  await page.goto('/app');
  await expect(page).toHaveURL(/\/settings\/security/);
  await expect(page.getByRole('button', { name: 'Cadastrar substituto' })).toHaveCount(0);
  await page.getByLabel('Código de seis dígitos').fill(totp(replacementSecret));
  await page.getByRole('button', { name: 'Confirmar segundo fator' }).click();
  await expect(page).toHaveURL(/\/app$/);
  expect(pageErrors).toBe(0);
  await clearFixtureMfa();
});

if (process.env.AUTH_ARTIFACT_PROBE === '1') {
  test('CT-40: falha controlada enquanto o segredo está visível', async ({ page, context }) => {
    await clearFixtureMfa();
    await localSession(context);
    await page.route('**/auth/v1/factors', async (route) => {
      await route.fulfill({
        json: {
          id: '99999999-9999-4999-8999-999999999999',
          type: 'totp',
          totp: {
            secret: process.env.AUTH_ARTIFACT_CANARY,
            qr_code:
              'data:image/svg+xml,' +
              encodeURIComponent(
                '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>',
              ),
            uri: 'otpauth://totp/synthetic',
          },
        },
      });
    });
    await page.goto('/settings/security');
    await page.getByRole('button', { name: 'Cadastrar autenticador', exact: true }).click();
    await expect(page.getByTestId('totp-copy')).toBeVisible();
    const copied = await copyEnrollment(page, context);
    expect(copied === process.env.AUTH_ARTIFACT_CANARY).toBe(true);
    expect((await page.locator('body').innerText()).includes(copied)).toBe(false);
    console.info('AUTH_ARTIFACT_PROBE_EXPOSED');
    if (process.env.AUTH_ARTIFACT_CASE === 'locator')
      await expect(page.getByRole('alert', { name: 'inexistente-ct40' })).toBeVisible({
        timeout: 100,
      });
    if (process.env.AUTH_ARTIFACT_CASE === 'url')
      await expect(page).toHaveURL(/\/pagina-inexistente$/, { timeout: 100 });
    expect(false, 'Falha sintética esperada para verificar privacidade de artefatos').toBe(true);
  });
}
