import { test, expect } from '@playwright/test';
import { z } from 'zod';
import { privateSession, clearFixtureMfa } from './local-auth';
import { formatBRL } from '../../src/domain/money/format';

test('US-03-05 / revisão Astra: provisórios cumulativos e prévia de cancelamento recompõem o conjunto', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  const ids: string[] = [];
  try {
    const members = z
      .array(z.object({ id: z.uuid(), profiles: z.object({ display_name: z.string() }) }))
      .length(2)
      .parse(
        (
          await client
            .from('household_members')
            .select('id,profiles!household_members_user_id_fkey(display_name)')
            .order('member_order')
        ).data,
      );
    const before = (
      await client
        .from('settlement_balances_read')
        .select('confirmed,provisional')
        .eq('member_id', members[0].id)
        .single()
    ).data!;
    const account = await client.rpc('create_manual_account', {
      p_payload: {
        name: `Banco de centavos ${crypto.randomUUID().slice(0, 8)}`,
        type: 'BANK',
        ownership: 'JOINT',
        ownerId: null,
      },
      p_version: 0,
      p_key: crypto.randomUUID(),
      p_reason: 'Banco sintético de projeção',
    });
    expect(account.data).toMatchObject({ ok: true });
    const payload = {
      description: `Centavos provisórios ${crypto.randomUUID().slice(0, 8)}`,
      period: '2052-08-01',
      dueDate: '2052-08-15',
      total: '2',
      components: [
        { description: 'Base sintética', kind: 'BASE', cents: '2', policy: { mode: 'HALF' } },
      ],
    };
    const preview = await client.rpc('preview_commitment', { p_payload: payload });
    const obligation = await client.rpc('create_commitment', {
      p_payload: payload,
      p_preview: (preview.data as { data: never }).data,
      p_version: 0,
      p_key: crypto.randomUUID(),
      p_reason: 'Obrigação sintética de dois centavos',
    });
    expect(obligation.data).toMatchObject({ ok: true });
    for (let index = 0; index < 2; index++) {
      const movement = await client.rpc('record_manual_entry', {
        p_payload: {
          accountId: (account.data as { data: { id: string } }).data.id,
          date: '2052-08-15',
          direction: 'OUT',
          cents: '1',
          description: `Relato de centavo ${index}`,
          economicType: 'EXPENSE',
          payerId: members[0].id,
          operatorId: members[1].id,
          categoryId: null,
          obligationId: (obligation.data as { data: { id: string } }).data.id,
        },
        p_version: 0,
        p_key: crypto.randomUUID(),
        p_reason: 'Relato sintético de um centavo',
      });
      expect(movement.data).toMatchObject({ ok: true });
      const payment = {
        transactionId: (movement.data as { data: { id: string } }).data.id,
        date: '2052-08-15',
        confirmed: false,
        contributions: ['1', '0'],
      };
      const reviewed = await client.rpc('preview_payment', { p_payload: payment });
      expect(reviewed.data).toMatchObject({ ok: true });
      const saved = await client.rpc('record_payment', {
        p_payload: payment,
        p_preview: (reviewed.data as { data: never }).data,
        p_version: 0,
        p_key: crypto.randomUUID(),
        p_reason: 'Pagamento provisório sintético',
      });
      expect(saved.data).toMatchObject({ ok: true });
      ids.push((saved.data as { data: { id: string } }).data.id);
    }
    const projected = (
      await client
        .from('settlement_balances_read')
        .select('confirmed,provisional')
        .eq('member_id', members[0].id)
        .single()
    ).data!;
    expect(projected.confirmed).toBe(before.confirmed);
    expect(BigInt(projected.provisional) - BigInt(before.provisional)).toBe(1n);
    await page.goto(`/app/acerto/pagamentos/${ids[0]}?periodo=2052-08&perspectiva=b`);
    await page.getByLabel('Motivo da reversão').fill('Cancelar o primeiro relato de centavo');
    await page.getByRole('button', { name: 'Revisar reversão' }).click();
    const dialog = page.getByRole('dialog');
    await expect(
      dialog
        .locator('dl > div')
        .filter({
          hasText: `Variação no crédito confirmado de ${members[0].profiles.display_name}`,
        })
        .locator('dd'),
    ).toHaveText(formatBRL(0n));
    await expect(
      dialog
        .locator('dl > div')
        .filter({
          hasText: `Variação na projeção provisória de ${members[0].profiles.display_name}`,
        })
        .locator('dd'),
    ).toHaveText(formatBRL(-1n));
    await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await expect(page.getByLabel('Motivo da reversão')).toHaveValue(
      'Cancelar o primeiro relato de centavo',
    );
    await page.getByRole('button', { name: 'Revisar reversão' }).click();
    await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Detalhe do movimento', exact: true }),
    ).toBeVisible();
    const after = (
      await client
        .from('settlement_balances_read')
        .select('confirmed,provisional')
        .eq('member_id', members[0].id)
        .single()
    ).data!;
    expect(after.confirmed).toBe(before.confirmed);
    expect(after.provisional).toBe(before.provisional);
    const allocation = (
      await client
        .from('payment_allocations_read')
        .select('financed_a,financed_b')
        .eq('payment_id', ids[1])
        .eq('payment_version', 1)
        .single()
    ).data;
    expect(allocation).toEqual({ financed_a: '1', financed_b: '0' });
    await page.goto(`/app/acerto/pagamentos/${ids[1]}?periodo=2052-08&perspectiva=b`);
    await expect(page.getByTestId('payment-summary').filter({ visible: true })).toContainText(
      'Provisório',
    );
    expect(
      (await client.from('settlement_postings_read').select('id').in('payment_id', ids)).data,
    ).toEqual([]);
  } finally {
    for (const id of ids) {
      const entry = (
        await client.from('payments_read').select('status,version').eq('id', id).single()
      ).data;
      if (entry && entry.status !== 'REVERSED')
        await client.rpc('reverse_payment', {
          p_id: id,
          p_date: '2052-08-15',
          p_version: entry.version,
          p_key: crypto.randomUUID(),
          p_reason: 'Encerrar fixture sintética de provisórios',
        });
    }
    await clearFixtureMfa();
  }
});
