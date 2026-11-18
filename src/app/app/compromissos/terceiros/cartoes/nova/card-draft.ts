import { MAX_LOAN_INSTALLMENTS } from '@/domain/cash-loans';
import { parseCivil } from '@/domain/dates/civil';
import { moneyInput, purchaseFields } from '@/domain/purchase-fields';
import { thirdPartyCardPayloadSchema, type ThirdPartyCardPayload } from '@/domain/third-party-card';

export type CardDraft = {
  description: string;
  creditor: string;
  creditorName: string;
  categoryId: string;
  acquiredOn: string;
  acquisitionCents: string;
  chargesCents: string;
  acquisitionDate: string;
  acquisitionCount: string;
  repaymentDate: string;
  repaymentCount: string;
  responsibility: ThirdPartyCardPayload['responsibility']['mode'];
  shareA: string;
  shareB: string;
  reason: string;
};

export const initialDraft: CardDraft = {
  description: '',
  creditor: '',
  creditorName: '',
  categoryId: '',
  acquiredOn: '',
  acquisitionCents: '',
  chargesCents: '',
  acquisitionDate: '',
  acquisitionCount: '1',
  repaymentDate: '',
  repaymentCount: '1',
  responsibility: 'INCOME_RATIO',
  shareA: '',
  shareB: '',
  reason: '',
};

export type CardIssue = { ok: false; field: keyof CardDraft; message: string };
function invalid(field: keyof CardDraft, message: string): CardIssue {
  return { ok: false, field, message };
}
export function cardDraftDate(value: string) {
  try {
    return parseCivil(value);
  } catch {
    return null;
  }
}
function money(value: string) {
  const parsed = moneyInput.safeParse(value);
  return parsed.success ? parsed.data : null;
}
function count(value: string) {
  if (!/^[0-9]{1,3}$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 && n <= MAX_LOAN_INSTALLMENTS ? n : null;
}

export function parseDraft(draft: CardDraft, copiesAcquisition: boolean) {
  const description = draft.description.trim();
  if (description.length < 3 || description.length > 200)
    return invalid('description', 'Informe uma descrição de 3 a 200 caracteres.');
  if (!draft.creditor) return invalid('creditor', 'Escolha ou cadastre o titular do cartão.');
  const name = draft.creditorName.trim();
  if (draft.creditor === 'NEW' && (name.length < 2 || name.length > 120))
    return invalid('creditorName', 'Informe o nome de exibição do titular.');
  const creditor: ThirdPartyCardPayload['creditor'] =
    draft.creditor === 'NEW' ? { kind: 'NEW', name } : { kind: 'EXISTING', id: draft.creditor };
  if (!draft.categoryId) return invalid('categoryId', 'Escolha uma categoria de consumo.');
  const acquiredOn = cardDraftDate(draft.acquiredOn);
  if (!acquiredOn) return invalid('acquiredOn', 'Informe a data da compra no formato dd/MM/aaaa.');
  const acquisitionCents = money(draft.acquisitionCents);
  if (!acquisitionCents || acquisitionCents === '0')
    return invalid('acquisitionCents', 'Informe um valor de compra maior que zero.');
  const chargesCents = draft.chargesCents ? money(draft.chargesCents) : '0';
  if (chargesCents === null) return invalid('chargesCents', 'Informe um valor válido de encargos.');
  const acquisitionDate = cardDraftDate(draft.acquisitionDate);
  if (!acquisitionDate)
    return invalid('acquisitionDate', 'Informe o primeiro vencimento da compra.');
  const acquisitionCount = count(draft.acquisitionCount);
  const countMessage = `Informe um número inteiro de 1 a ${MAX_LOAN_INSTALLMENTS} parcelas.`;
  if (!acquisitionCount) return invalid('acquisitionCount', countMessage);
  const repaymentDate = copiesAcquisition ? acquisitionDate : cardDraftDate(draft.repaymentDate);
  if (!repaymentDate)
    return invalid('repaymentDate', 'Informe o primeiro vencimento do reembolso.');
  const repaymentCount = copiesAcquisition ? acquisitionCount : count(draft.repaymentCount);
  if (!repaymentCount) return invalid('repaymentCount', countMessage);
  const purchase = BigInt(acquisitionCents);
  if (purchase < BigInt(acquisitionCount))
    return invalid(
      'acquisitionCount',
      'O valor da compra precisa cobrir pelo menos um centavo por parcela.',
    );
  if (purchase < BigInt(repaymentCount))
    return invalid(
      'repaymentCount',
      'O principal do reembolso precisa cobrir pelo menos um centavo por parcela.',
    );

  const mode = draft.responsibility;
  let responsibility: ThirdPartyCardPayload['responsibility'];
  if (mode === 'CUSTOM_PERCENT' || mode === 'CUSTOM_AMOUNT') {
    const a = money(draft.shareA);
    const b = money(draft.shareB);
    const percent = mode === 'CUSTOM_PERCENT';
    if (a === null || b === null || BigInt(a) + BigInt(b) !== (percent ? 10000n : purchase))
      return invalid(
        'shareA',
        percent ? 'Os percentuais devem somar 100%.' : 'Os valores devem somar o valor da compra.',
      );
    responsibility = percent ? { mode, points: [a, b] } : { mode, amounts: [a, b] };
  } else responsibility = { mode };
  const reason = purchaseFields.shape.reason.safeParse(draft.reason);
  if (!reason.success) return invalid('reason', 'Informe uma justificativa de 3 a 500 caracteres.');
  const payload = thirdPartyCardPayloadSchema.safeParse({
    description,
    creditor,
    categoryId: draft.categoryId,
    acquiredOn,
    acquisitionCents,
    chargesCents,
    responsibility,
    acquisition: { firstDueDate: acquisitionDate, installmentCount: acquisitionCount },
    repayment: { firstDueDate: repaymentDate, installmentCount: repaymentCount },
  });
  return payload.success
    ? { ok: true as const, payload: payload.data, reason: reason.data }
    : invalid('acquisitionCents', 'Revise os valores e os calendários da compra.');
}
