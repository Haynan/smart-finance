import { expect, it } from 'vitest';
import households from '../fixtures/households.json';
import examples from '../fixtures/examples.json';

it('fornece duas pessoas, família estrangeira e E01–E06 sem dados reais', () => {
  expect(households.synthetic).toBe(true);
  expect(households.households).toHaveLength(2);
  expect(
    households.members.filter((person) => person.householdId === households.households[0].id),
  ).toHaveLength(2);
  expect(households.members.every((person) => person.email.endsWith('@example.test'))).toBe(true);
  expect(examples.examples.map((example) => example.id)).toEqual([
    'E01',
    'E02',
    'E03',
    'E04',
    'E05',
    'E06',
  ]);
  expect(examples.synthetic).toBe(true);
});
