import {
  cashLoanPayloadSchema,
  MAX_LOAN_INSTALLMENTS,
  type CashLoanPayload,
  type CashLoanReceiptOption,
} from '@/domain/cash-loans';
import { parseCivil } from '@/domain/dates/civil';
import { moneyInput, purchaseFields } from '@/domain/purchase-fields';

export type LoanDraft = {
  description: string;
  creditor: string;
  creditorName: string;
  contractDate: string;
  origin: 'NEW' | 'OPENING';
  received: CashLoanReceiptOption | null;
  confirmCash: boolean;
  asOfDate: string;
  principal: string;
  charges: string;
  total: string;
  discount: string;
  discountReason: string;
  balance: string;
  remainingPrincipal: string;
  remainingCharges: string;
  priorPaidCount: string;
  priorPaidCents: string;
  firstDueDate: string;
  installmentCount: string;
  responsibility: CashLoanPayload['responsibility']['mode'];
  shareA: string;
  shareB: string;
  reason: string;
};
export const initialDraft: LoanDraft = {
  description: '',
  creditor: '',
  creditorName: '',
  contractDate: '',
  origin: 'NEW',
  received: null,
  confirmCash: false,
  asOfDate: '',
  principal: '',
  charges: '',
  total: '',
  discount: '',
  discountReason: '',
  balance: '',
  remainingPrincipal: '',
  remainingCharges: '',
  priorPaidCount: '',
  priorPaidCents: '',
  firstDueDate: '',
  installmentCount: '1',
  responsibility: 'INCOME_RATIO',
  shareA: '',
  shareB: '',
  reason: '',
};

export type DraftIssue = { ok: false; field: keyof LoanDraft; message: string };
function error(field: DraftIssue['field'], message: string): DraftIssue {
  return { ok: false, field, message };
}
function civil(value: string) {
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

export function validateDraft(
  draft: LoanDraft,
  step: number,
): DraftIssue | { ok: true; payload?: CashLoanPayload; reason?: string } {
  const description = draft.description.trim();
  if (description.length < 3 || description.length > 200)
    return error('description', 'Informe uma descrição de 3 a 200 caracteres.');
  if (!draft.creditor) return error('creditor', 'Escolha ou cadastre o credor.');
  const name = draft.creditorName.trim();
  if (draft.creditor === 'NEW' && (name.length < 2 || name.length > 120))
    return error('creditorName', 'Informe o nome de exibição do credor.');
  const creditor: CashLoanPayload['creditor'] =
    draft.creditor === 'NEW' ? { kind: 'NEW', name } : { kind: 'EXISTING', id: draft.creditor };
  const contractDate = civil(draft.contractDate);
  if (!contractDate)
    return error('contractDate', 'Informe a data do contrato no formato dd/MM/aaaa.');
  const opening = draft.origin === 'OPENING';
  const asOfDate = opening ? civil(draft.asOfDate) : null;
  if (opening && !asOfDate) return error('asOfDate', 'Informe a data de referência do saldo.');
  if (!opening && !draft.received) return error('received', 'Escolha uma entrada para vincular.');
  if (!opening && draft.received?.requiresCashConfirmation && !draft.confirmCash)
    return error('confirmCash', 'Confirme o recebimento em espécie.');
  if (step === 0) return { ok: true };

  const principalCents = money(draft.principal);
  const chargesCents = money(draft.charges);
  const totalToRepayCents = money(draft.total);
  if ((!opening || draft.principal) && (!principalCents || principalCents === '0'))
    return error('principal', 'Informe um principal maior que zero.');
  if (!opening && principalCents !== draft.received?.cents)
    return error('principal', 'O principal deve corresponder ao valor da entrada escolhida.');
  if ((!opening || draft.charges) && chargesCents === null)
    return error('charges', 'Informe o valor dos encargos manuais. Use zero quando aplicável.');
  if ((!opening || draft.total) && (!totalToRepayCents || totalToRepayCents === '0'))
    return error('total', 'Informe o total a devolver.');
  const discountCents = draft.discount ? money(draft.discount) : '0';
  const discountReason = draft.discountReason.trim();
  if (discountCents === null) return error('discount', 'Informe o valor do desconto ou perdão.');
  if (discountCents !== '0' && (discountReason.length < 3 || discountReason.length > 500))
    return error('discountReason', 'Justifique o desconto ou perdão em 3 a 500 caracteres.');
  const forgiveness =
    discountCents === '0' ? null : { cents: discountCents, reason: discountReason };
  if (
    principalCents &&
    totalToRepayCents &&
    ((BigInt(totalToRepayCents) < BigInt(principalCents) && !forgiveness) ||
      (chargesCents !== null &&
        BigInt(totalToRepayCents) !==
          BigInt(principalCents) + BigInt(chargesCents) - BigInt(discountCents)))
  )
    return error(
      'total',
      'O total precisa corresponder ao principal, aos encargos e ao desconto ou perdão informado.',
    );

  let receipt: CashLoanPayload['receipt'];
  if (opening) {
    const balanceCents = money(draft.balance);
    if (!balanceCents || balanceCents === '0')
      return error('balance', 'Informe um saldo remanescente maior que zero.');
    const remainingPrincipalCents = money(draft.remainingPrincipal);
    const remainingChargesCents = money(draft.remainingCharges);
    if (draft.remainingPrincipal && remainingPrincipalCents === null)
      return error('remainingPrincipal', 'Informe um valor válido de principal remanescente.');
    if (draft.remainingCharges && remainingChargesCents === null)
      return error('remainingCharges', 'Informe um valor válido de encargos remanescentes.');
    if ((remainingPrincipalCents === null) !== (remainingChargesCents === null))
      return remainingPrincipalCents === null
        ? error(
            'remainingPrincipal',
            'Informe o principal remanescente ou deixe a composição em branco.',
          )
        : error(
            'remainingCharges',
            'Informe os encargos remanescentes ou deixe a composição em branco.',
          );
    if (
      remainingPrincipalCents !== null &&
      remainingChargesCents !== null &&
      BigInt(remainingPrincipalCents) + BigInt(remainingChargesCents) !== BigInt(balanceCents)
    )
      return error('balance', 'O principal e os encargos remanescentes devem somar o saldo.');
    const priorPaidCount = draft.priorPaidCount ? Number(draft.priorPaidCount) : null;
    if (
      draft.priorPaidCount &&
      (!/^[0-9]{1,3}$/.test(draft.priorPaidCount) || priorPaidCount! > MAX_LOAN_INSTALLMENTS)
    )
      return error('priorPaidCount', 'Informe uma quantidade válida de parcelas já pagas.');
    const priorPaidCents = money(draft.priorPaidCents);
    if (draft.priorPaidCents && priorPaidCents === null)
      return error('priorPaidCents', 'Informe um valor já pago válido.');
    if (totalToRepayCents !== null && BigInt(balanceCents) > BigInt(totalToRepayCents))
      return error('total', 'O saldo remanescente não pode exceder o total original a devolver.');
    if (
      totalToRepayCents !== null &&
      priorPaidCents !== null &&
      BigInt(priorPaidCents) + BigInt(balanceCents) !== BigInt(totalToRepayCents)
    )
      return error('total', 'O valor já pago e o saldo remanescente devem somar o total original.');
    receipt = {
      kind: 'OPENING',
      asOfDate: asOfDate!,
      balanceCents,
      remainingPrincipalCents,
      remainingChargesCents,
      priorPaidCount,
      priorPaidCents,
    };
  } else {
    const received = draft.received!;
    receipt = {
      kind: 'NEW',
      transactionId: received.id,
      transactionVersion: received.version,
      confirmCash: received.requiresCashConfirmation && draft.confirmCash,
    };
  }
  const firstDueDate = civil(draft.firstDueDate);
  if (!firstDueDate) return error('firstDueDate', 'Informe o vencimento no formato dd/MM/aaaa.');
  const installmentCount = Number(draft.installmentCount);
  if (
    !/^[0-9]{1,3}$/.test(draft.installmentCount) ||
    installmentCount < 1 ||
    installmentCount > MAX_LOAN_INSTALLMENTS
  )
    return error(
      'installmentCount',
      `Informe um número inteiro de 1 a ${MAX_LOAN_INSTALLMENTS} parcelas.`,
    );
  const outstanding = receipt.kind === 'OPENING' ? receipt.balanceCents : totalToRepayCents!;
  if (BigInt(outstanding) < BigInt(installmentCount))
    return error('installmentCount', 'O saldo precisa ter pelo menos um centavo por parcela.');
  if (step === 1) return { ok: true };

  const mode = draft.responsibility;
  let responsibility: CashLoanPayload['responsibility'];
  if (mode === 'CUSTOM_PERCENT' || mode === 'CUSTOM_AMOUNT') {
    const a = money(draft.shareA);
    const b = money(draft.shareB);
    const isPercent = mode === 'CUSTOM_PERCENT';
    if (
      a === null ||
      b === null ||
      BigInt(a) + BigInt(b) !== BigInt(isPercent ? '10000' : outstanding)
    )
      return error(
        'shareA',
        isPercent
          ? 'Os percentuais devem somar 100%.'
          : 'Os valores devem somar o saldo a devolver.',
      );
    responsibility = isPercent ? { mode, points: [a, b] } : { mode, amounts: [a, b] };
  } else responsibility = { mode };
  const reason = purchaseFields.shape.reason.safeParse(draft.reason);
  if (!reason.success) return error('reason', 'Informe uma justificativa de 3 a 500 caracteres.');
  const payload = cashLoanPayloadSchema.safeParse({
    description,
    creditor,
    contractDate,
    principalCents,
    chargesCents,
    totalToRepayCents,
    forgiveness,
    responsibility,
    firstDueDate,
    installmentCount,
    receipt,
  });
  return payload.success
    ? { ok: true, payload: payload.data, reason: reason.data }
    : error('reason', 'Revise os dados do empréstimo nas etapas anteriores.');
}
