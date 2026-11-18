import {
  bankDifferencePayloadSchema,
  type BankDifference,
  type BankDifferencePayload,
} from '@/domain/bank-difference';
import { parsePeriod } from '@/domain/dates/civil';
import { moneyInput } from '@/domain/purchase-fields';

type Adjustment = BankDifferencePayload['adjustments'][number];
export const adjustmentLabels: Record<Adjustment['kind'], string> = {
  CONTRACT_INTEREST: 'Juros contratuais',
  LATE_INTEREST: 'Juros de atraso',
  LATE_FEE: 'Multa de atraso',
  FEE: 'Tarifa',
  ONE_OFF_ADJUSTMENT: 'Correção pontual',
  DISCOUNT: 'Desconto',
  OTHER: 'Outro ajuste',
};
export const adjustableSigns = (kind: string) => kind === 'ONE_OFF_ADJUSTMENT' || kind === 'OTHER';
export const eligibleCost = (kind: string) => ['LATE_INTEREST', 'LATE_FEE', 'FEE'].includes(kind);
export type AdjustmentDraft = {
  id: number;
  kind: Adjustment['kind'] | '';
  amount: string;
  sign: 'increase' | 'decrease' | '';
  mode: Adjustment['policy']['mode'] | '';
  shares: [string, string];
  reason: string;
  avoidable: boolean;
  categoryId: string;
};
export function adjustmentDraft(id: number): AdjustmentDraft {
  return {
    id,
    kind: '',
    amount: '',
    sign: '',
    mode: '',
    shares: ['', ''],
    reason: '',
    avoidable: false,
    categoryId: '',
  };
}

export type DifferenceDraft = {
  decision: BankDifferencePayload['decision'];
  regular: string;
  future: boolean;
  futurePeriod: string;
  futureShares: [string, string];
  adjustments: AdjustmentDraft[];
  apply: string;
  settle: boolean;
  reason: string;
};

function money(value: string) {
  const parsed = moneyInput.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function issue(field: string, message: string) {
  return { ok: false as const, field, message };
}

export function parseDifferenceDraft(
  difference: BankDifference,
  draft: DifferenceDraft,
  futureCustomAmounts: boolean,
) {
  const reason = draft.reason.trim();
  if (reason.length < 3 || reason.length > 500)
    return issue('difference-reason', 'Informe uma justificativa de 3 a 500 caracteres.');
  const request: BankDifferencePayload = {
    paymentId: difference.paymentId,
    paymentVersion: difference.paymentVersion,
    obligationId: difference.obligationId,
    obligationVersion: difference.obligationVersion,
    explanationVersion: difference.explanationVersion,
    decision: draft.decision,
    regularCents: null,
    future: null,
    adjustments: [],
    applyPendingCents: '0',
    settle: false,
  };

  if (draft.decision === 'EXPLAIN') {
    if (draft.regular || draft.future) {
      const value = money(draft.regular);
      if (!value || value === '0')
        return issue('difference-regular', 'Informe um novo valor regular maior que zero.');
      request.regularCents = value;
    }
    if (draft.future) {
      const recurrence = difference.recurrence;
      let period: string;
      try {
        period = `${parsePeriod(draft.futurePeriod)}-01`;
      } catch {
        return issue('difference-future-period', 'Informe a vigência no formato MM/aaaa.');
      }
      if (!recurrence?.nextPeriod || period < recurrence.nextPeriod)
        return issue('difference-future-period', 'Escolha a próxima competência ou uma posterior.');
      let customAmounts: [string, string] | null = null;
      if (futureCustomAmounts) {
        const [a, b] = draft.futureShares.map(money);
        if (a === null || b === null || BigInt(a) + BigInt(b) !== BigInt(request.regularCents!))
          return issue(
            'difference-future-share-0',
            'Informe os dois valores que somam o novo valor regular.',
          );
        customAmounts = [a, b];
      }
      request.future = { period, version: recurrence.version, customAmounts };
    }
    for (const line of draft.adjustments) {
      const field = `difference-adjustment-${line.id}`;
      if (!line.kind) return issue(`${field}-kind`, 'Escolha o tipo de ajuste.');
      if (adjustableSigns(line.kind) && !line.sign)
        return issue(`${field}-sign`, 'Indique se o ajuste é um acréscimo ou uma redução.');
      const value = money(line.amount);
      if (!value || value === '0')
        return issue(`${field}-amount`, 'Informe um valor de ajuste maior que zero.');
      if (!line.mode) return issue(`${field}-policy`, 'Escolha como dividir este ajuste.');
      let policy: Adjustment['policy'];
      if (line.mode === 'CUSTOM_PERCENT' || line.mode === 'CUSTOM_AMOUNT') {
        const [a, b] = line.shares.map(money);
        const expected = line.mode === 'CUSTOM_PERCENT' ? '10000' : value;
        if (a === null || b === null || BigInt(a) + BigInt(b) !== BigInt(expected))
          return issue(
            `${field}-share-0`,
            line.mode === 'CUSTOM_PERCENT'
              ? 'Informe percentuais que somem 100%.'
              : 'Informe valores que somem o ajuste.',
          );
        policy =
          line.mode === 'CUSTOM_PERCENT'
            ? { mode: 'CUSTOM_PERCENT', points: [a, b] }
            : { mode: 'CUSTOM_AMOUNT', amounts: [a, b] };
      } else policy = { mode: line.mode };
      const rationale = line.reason.trim();
      if (rationale.length < 3 || rationale.length > 500)
        return issue(
          `${field}-reason`,
          'Informe uma justificativa de 3 a 500 caracteres para o ajuste.',
        );
      const negative =
        line.kind === 'DISCOUNT' || (adjustableSigns(line.kind) && line.sign === 'decrease');
      request.adjustments.push({
        kind: line.kind,
        signedCents: negative ? `-${value}` : value,
        policy,
        reason: rationale,
        avoidable: eligibleCost(line.kind) && line.avoidable,
        categoryId: line.categoryId || null,
      });
    }
    const applied = draft.apply ? money(draft.apply) : '0';
    if (applied === null || BigInt(applied) > BigInt(difference.pendingMovementCents))
      return issue('difference-apply', 'Informe um valor de até o excedente sem alocação.');
    request.applyPendingCents = applied;
    request.settle = draft.settle;
  }

  const parsed = bankDifferencePayloadSchema.safeParse(request);
  return parsed.success
    ? { ok: true as const, payload: parsed.data, reason }
    : issue('difference-decision', 'Revise os dados da explicação.');
}
