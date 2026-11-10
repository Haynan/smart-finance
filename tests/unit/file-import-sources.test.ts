import { expect, test } from 'vitest';
import {
  duplicateCandidateSchema,
  importSourceLabels,
  importRowReadSchema,
} from '@/domain/imports';
import { navigation } from '@/components/navigation';

test('US-04-06: origem CSV/OFX permanece explícita em coincidências sem eliminar dados manuais', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const second = '22222222-2222-4222-8222-222222222222';
  const record = {
    description: 'Compra sintética',
    date: '2026-11-10',
    direction: 'OUT',
    cents: '12095',
    originalCents: '-12095',
    originalCurrency: 'BRL',
  };
  for (const source of ['CSV', 'OFX']) {
    expect(
      duplicateCandidateSchema.safeParse({
        id,
        account_id: id,
        first_transaction_id: id,
        second_transaction_id: second,
        match_kind: 'ATTRIBUTES',
        matched_value: null,
        first_record: { ...record, id, source },
        second_record: { ...record, id: second, source: 'MANUAL' },
      }).success,
    ).toBe(true);
    expect(importSourceLabels[source]).toBe(`Arquivo ${source}`);
  }
});
test('US-04-06: importações têm título e navegação próprios sem ocupar a barra mobile', () => {
  expect(navigation.find((item) => item.href === '/app/importacoes')).toMatchObject({
    label: 'Importações de extratos',
  });
  expect(navigation.find((item) => item.href === '/app/importacoes')).not.toHaveProperty('mobile');
});

test('US-04-06: leitura exige valor monetário textual e mantém proveniência mesmo desfeita', () => {
  expect(importRowReadSchema).toBeDefined();
  expect(importRowReadSchema.shape.canonical.shape.cents.safeParse('12095').success).toBe(true);
  expect(importRowReadSchema.shape.canonical.shape.cents.safeParse(12095).success).toBe(false);
  expect(importRowReadSchema.shape.import_undone_at.safeParse(null).success).toBe(true);
});
