import { expect, it } from 'vitest';

const fields = {
  description: 'Compra sintética',
  period: '2026-11-01',
  dueDate: '15/11/2026',
  total: '100,00',
  reason: 'Registrar divisão sintética',
  components: [
    {
      description: 'Item sintético',
      kind: 'BASE',
      cents: '100,00',
      policy: { mode: 'CUSTOM_PERCENT', points: ['33,33', '66,67'] },
    },
  ],
};
it('US-03-03: formulário converte reais, datas e percentuais sem Number', async () => {
  const { purchaseFields } = await import('@/domain/purchase-fields');
  const value = purchaseFields.parse(fields);
  expect(value.total).toBe('10000');
  expect(value.dueDate).toBe('2026-11-15');
  expect(value.components[0].policy).toEqual({ mode: 'CUSTOM_PERCENT', points: ['3333', '6667'] });
  expect(
    purchaseFields.parse({
      ...fields,
      components: [
        { ...fields.components[0], policy: { mode: 'CUSTOM_AMOUNT', amounts: ['70,00', '30,00'] } },
      ],
    }).components[0].policy,
  ).toEqual({ mode: 'CUSTOM_AMOUNT', amounts: ['7000', '3000'] });
});
it('US-03-03: entradas inválidas não abrem confirmação financeira', async () => {
  const { purchaseFields } = await import('@/domain/purchase-fields');
  for (const value of [
    { ...fields, total: '' },
    { ...fields, dueDate: '31/02/2026' },
    { ...fields, reason: 'ab' },
    { ...fields, components: [{ ...fields.components[0], cents: '0' }] },
    {
      ...fields,
      components: [
        { ...fields.components[0], policy: { mode: 'CUSTOM_PERCENT', points: ['101', '0'] } },
      ],
    },
  ])
    expect(purchaseFields.safeParse(value).success).toBe(false);
});
