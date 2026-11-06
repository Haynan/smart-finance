import { test, expect } from '@playwright/test';
import { privateSession, clearFixtureMfa } from './local-auth';

test('US-03-05 / CT-37/54: dois integrantes confirmam sob lock sem repetir origem nem exceder obrigação', async ({
  context,
  browser,
}) => {
  const otherContext = await browser.newContext();
  try {
    const clientB = await privateSession(context);
    const clientA = await privateSession(otherContext, 'A');
    expect((await clientA.auth.getUser()).data.user?.id).toBe(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    );
    const clients = [clientA, clientB];
    const members = (
      await clientB.from('household_members').select('id,user_id').order('member_order')
    ).data!;
    const suffix = crypto.randomUUID().slice(0, 8);
    const account = await clientB.rpc('create_manual_account', {
      p_payload: {
        name: `Caixa concorrente ${suffix}`,
        type: 'CASH',
        ownership: 'JOINT',
        ownerId: null,
      },
      p_version: 0,
      p_key: crypto.randomUUID(),
      p_reason: 'Caixa sintético para concorrência',
    });
    expect(account.data).toMatchObject({ ok: true });
    const accountId = (account.data as { data: { id: string } }).data.id;
    async function purchase() {
      const payload = {
        description: `Consumo concorrente ${crypto.randomUUID().slice(0, 8)}`,
        period: '2043-03-01',
        dueDate: '2043-03-15',
        total: '100',
        components: [
          { description: 'Consumo dividido', kind: 'BASE', cents: '100', policy: { mode: 'HALF' } },
        ],
      };
      const preview = await clientB.rpc('preview_commitment', { p_payload: payload });
      expect(preview.data).toMatchObject({ ok: true });
      const result = await clientB.rpc('create_commitment', {
        p_payload: payload,
        p_preview: (preview.data as { data: never }).data,
        p_version: 0,
        p_key: crypto.randomUUID(),
        p_reason: 'Consumo sintético concorrente',
      });
      expect(result.data).toMatchObject({ ok: true });
      return (result.data as { data: { id: string } }).data.id;
    }
    async function movement(obligationId: string) {
      const response = await clientB.rpc('record_manual_entry', {
        p_payload: {
          accountId,
          date: '2043-03-15',
          direction: 'OUT',
          cents: '100',
          description: 'Saída concorrente sintética',
          economicType: 'EXPENSE',
          payerId: members[0].id,
          operatorId: null,
          categoryId: null,
          obligationId,
        },
        p_version: 0,
        p_key: crypto.randomUUID(),
        p_reason: 'Movimento sintético concorrente',
      });
      expect(response.data).toMatchObject({ ok: true });
      return (response.data as { data: { id: string } }).data.id;
    }
    const obligation = await purchase();
    const sources = [await movement(obligation), await movement(obligation)];
    const payloads = sources.map((transactionId) => ({
      transactionId,
      date: '2043-03-15',
      confirmed: true,
      contributions: ['100', '0'],
    }));
    const previews = await Promise.all(
      clients.map((client, index) => client.rpc('preview_payment', { p_payload: payloads[index] })),
    );
    for (const preview of previews) expect(preview.data).toMatchObject({ ok: true });
    const results = await Promise.all(
      clients.map((client, index) =>
        client.rpc('record_payment', {
          p_payload: payloads[index],
          p_preview: (previews[index].data as { data: never }).data,
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Confirmar concorrência em espécie',
        }),
      ),
    );
    expect(results.filter((r) => (r.data as { ok: boolean }).ok)).toHaveLength(1);
    expect(results.find((r) => !(r.data as { ok: boolean }).ok)?.data).toMatchObject({
      ok: false,
      code: 'ALLOCATION_EXCEEDS_BALANCE',
    });
    const allocations = await clientB
      .from('payment_allocations_read')
      .select('cents')
      .eq('obligation_id', obligation);
    expect(allocations.data?.map((row) => row.cents)).toEqual(['100']);

    const second = await purchase();
    const source = await movement(second);
    const payload = {
      transactionId: source,
      date: '2043-03-15',
      confirmed: true,
      contributions: ['100', '0'],
    };
    const preview = await clientB.rpc('preview_payment', { p_payload: payload });
    expect(preview.data).toMatchObject({ ok: true });
    const requests = clients.map(() => ({
      p_payload: payload,
      p_preview: (preview.data as { data: never }).data,
      p_version: 0,
      p_key: crypto.randomUUID(),
      p_reason: 'Mesma origem confirmada concorrentemente',
    }));
    const same = await Promise.all(
      clients.map((client, index) => client.rpc('record_payment', requests[index])),
    );
    expect(same.filter((r) => (r.data as { ok: boolean }).ok)).toHaveLength(1);
    expect(same.find((r) => !(r.data as { ok: boolean }).ok)?.data).toMatchObject({
      ok: false,
      code: 'VERSION_CONFLICT',
    });
    const winner = same.findIndex((r) => (r.data as { ok: boolean }).ok);
    expect((await clients[winner].rpc('record_payment', requests[winner])).data).toEqual(
      same[winner].data,
    );
    const paymentId = (same[winner].data as { data: { id: string } }).data.id;
    const rows = await clientB
      .from('payments_read')
      .select('id,confirmed_by', { count: 'exact' })
      .eq('transaction_id', source);
    expect(rows.count).toBe(1);
    expect(rows.data?.[0].confirmed_by).toBe(members[winner].id);
    const postings = await clientB
      .from('settlement_postings_read')
      .select('cents')
      .eq('payment_id', paymentId);
    expect(postings.data).toHaveLength(2);
    expect(postings.data!.reduce((sum, row) => sum + BigInt(row.cents), 0n)).toBe(0n);
    const reversed = await clients[1 - winner].rpc('reverse_payment', {
      p_id: paymentId,
      p_date: '2043-03-16',
      p_version: 1,
      p_key: crypto.randomUUID(),
      p_reason: 'Outro integrante reverte o snapshot aprovado',
    });
    expect(reversed.data).toMatchObject({ ok: true, version: 2 });
    expect(
      (await clientB.from('transactions_read').select('status').eq('id', source).single()).data
        ?.status,
    ).toBe('POSTED');
  } finally {
    await otherContext.close();
    await clearFixtureMfa('A');
    await clearFixtureMfa();
  }
});
