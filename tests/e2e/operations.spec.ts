import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { clearFixtureMfa, localSession, privateSession } from './local-auth';

const exact = { exact: true };
const settings = '/app/configuracoes';
const operations = `${settings}/operacao`;
const period = '2048-06';

test('US-11-01: proprietário retorna após MFA e registra a conferência manual do plano', async ({
  page,
  context,
}) => {
  await clearFixtureMfa('A');
  try {
    await localSession(context, 'a@example.test');
    await page.goto(`${operations}?periodo=${period}`);
    await expect(page).toHaveURL(/\/settings\/security(?:\?|$)/);
    await expect(page.getByRole('heading', { name: 'Painel técnico', exact: true })).toHaveCount(0);

    const owner = await privateSession(context, 'A');
    const membership = await owner.from('my_membership').select('role').single();
    expect(membership.error).toBeNull();
    expect(membership.data?.role).toBe('owner');
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`${settings}?periodo=${period}`);
    const sections = page.getByRole('navigation', { name: 'Seções de configuração', exact: true });
    const destination = sections.getByRole('link', { name: 'Operação', exact: true });
    await expect(destination).toHaveAttribute('href', `${operations}?periodo=${period}`);
    await destination.press('Enter');
    await expect(
      page.getByRole('heading', { name: 'Painel técnico', level: 1, exact: true }),
    ).toBeVisible();
    for (const name of [
      'Rotina diária',
      'Sincronizações',
      'Conexões',
      'Capacidade',
      'Planos gratuitos',
    ]) {
      await expect(page.getByRole('region', { name, exact: true })).toBeVisible();
    }

    const plans = page.getByRole('region', { name: 'Planos gratuitos', exact: true });
    await expect(plans.getByText('Conferir plano de Vercel', exact)).toBeVisible();
    await plans.getByText('Conferir plano de Supabase', exact).press('Enter');
    const status = plans.getByLabel('Situação do plano de Supabase', exact);
    const reason = plans.getByLabel('Justificativa da conferência de Supabase', exact);
    const review = plans.getByRole('button', {
      name: 'Revisar conferência de Supabase',
      exact: true,
    });
    await status.selectOption({ label: 'Plano gratuito conferido' });
    await review.press('Enter');
    await expect(plans.getByRole('alert')).toContainText(/justificativa|motivo|pelo menos/i);
    await expect(page.getByRole('dialog')).toHaveCount(0);

    const explanation = `Conferência manual no painel sintético ${crypto.randomUUID().slice(0, 8)}`;
    await reason.fill(explanation);
    await review.press('Enter');
    const dialog = page.getByRole('dialog', {
      name: 'Registrar conferência de Supabase',
      exact: true,
    });
    await expect(
      dialog.getByRole('heading', { name: 'Registrar conferência de Supabase', exact: true }),
    ).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(review).toBeFocused();
    await expect(reason).toHaveValue(explanation);
    const decisions = () =>
      owner
        .from('audit_events')
        .select('id,reason,changes')
        .eq('action', 'operation.plan')
        .eq('reason', explanation);
    const before = await decisions();
    expect(before.error).toBeNull();
    expect(before.data).toEqual([]);

    await review.press('Enter');
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).press('Enter');
    await expect(plans.getByText('Conferência manual registrada.', exact)).toBeFocused();
    const after = await decisions();
    expect(after.error).toBeNull();
    expect(after.data).toHaveLength(1);
    expect(after.data?.[0]).toMatchObject({
      reason: explanation,
      changes: {
        after: {
          platform: expect.stringMatching(/^supabase$/i),
          confirmed: true,
          confirmedAt: expect.any(String),
          version: expect.any(Number),
        },
      },
    });

    await page.reload();
    await expect(plans.getByText('Free · Plano gratuito conferido', exact)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(
      (
        await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
          .analyze()
      ).violations,
    ).toEqual([]);
  } finally {
    await clearFixtureMfa('A');
  }
});

test('US-11-01: outro integrante com AAL2 não recebe o link nem o painel', async ({
  page,
  context,
}) => {
  const member = await privateSession(context);
  try {
    const role = await member.from('my_membership').select('role').single();
    expect(role.error).toBeNull();
    expect(role.data?.role).toBe('member');
    const query = `periodo=${period}&perspectiva=b&ocultar=1`;
    await page.goto(`${settings}?${query}`);
    const settingsHeading = page.getByRole('heading', {
      name: 'Histórico de alterações',
      level: 1,
      exact: true,
    });
    await expect(settingsHeading).toBeVisible();
    const operationLink = page.getByRole('link', { name: 'Operação', exact: true });
    await expect(operationLink).toHaveCount(0);
    await page.goto(`${operations}?${query}`);
    await expect(settingsHeading).toBeVisible();
    const destination = new URL(page.url());
    expect(destination.pathname).toBe(settings);
    expect(destination.searchParams.get('periodo')).toBe(period);
    expect(destination.searchParams.get('perspectiva')).toBe('b');
    expect(destination.searchParams.get('ocultar')).toBe('1');
    await expect(operationLink).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Painel técnico', exact: true })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Planos gratuitos', exact: true })).toHaveCount(
      0,
    );
  } finally {
    await clearFixtureMfa();
  }
});
