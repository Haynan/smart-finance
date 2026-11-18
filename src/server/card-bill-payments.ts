import 'server-only';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './db/database.types';
import { transferLegSchema } from '@/domain/transfers';
import { paymentStatusSchema } from '@/domain/money/payments';
import { cardBillPaymentPreviewSchema } from '@/domain/money/card-bill-payments';
import { incomeSchema } from '@/domain/money/income';
import { civilDate } from '@/domain/dates/civil';
import type { CardBill } from '@/domain/card-bills';
import { readProvisionalPaymentCredit } from './payment-projection';

const id = z.uuid();
const version = z.number().int().positive();
const aggregate = z.string().regex(/^(0|[1-9]\d{0,17})$/);
const stateSchema = z.object({
  paid_cents: aggregate,
  reserved_cents: aggregate,
  open_cents: aggregate.nullable(),
  pending_cents: aggregate,
});
const targetSchema = z.object({
  item_id: id.nullable(),
  obligation_id: id.nullable(),
  description: z.string().min(1),
  open_cents: incomeSchema.shape.cents.nullable(),
});
const transferSchema = z.object({
  id,
  version,
  outgoing: transferLegSchema.nullable(),
  incoming: transferLegSchema.nullable(),
});
const paymentSchema = z.object({
  id,
  version,
  status: paymentStatusSchema,
  transaction_id: id,
  card_bill_id: id.nullable(),
  amount: incomeSchema.shape.cents,
  paid_on: civilDate,
});

export async function allRows<Row>(
  page: (first: number, last: number) => PromiseLike<{ data: Row[] | null; error: unknown }>,
): Promise<Row[] | null> {
  const rows: Row[] = [];
  while (true) {
    const result = await page(rows.length, rows.length + 99);
    if (result.error || !result.data) return null;
    rows.push(...result.data);
    if (result.data.length < 100) return rows;
  }
}

export async function readCardBillPaymentGeneration(
  client: SupabaseClient<Database>,
  householdId: string,
  paymentId: string,
  generation: number,
) {
  const result = await client
    .from('card_payment_versions_read')
    .select('snapshot')
    .eq('household_id', householdId)
    .eq('payment_id', paymentId)
    .eq('payment_version', generation)
    .maybeSingle();
  const parsed = cardBillPaymentPreviewSchema.safeParse(result.data?.snapshot);
  return !result.error && parsed.success ? parsed.data : null;
}

export async function readCardBillPaymentDetail(
  client: SupabaseClient<Database>,
  householdId: string,
  payment: {
    id: string;
    transaction_id: string;
    amount: string;
    posting_date: string;
    version: number;
    status: z.infer<typeof paymentStatusSchema>;
  },
) {
  const { id, status } = payment;
  const generation = status === 'REVERSED' ? payment.version - 1 : payment.version;
  const [snapshot, events, projected, projection] = await Promise.all([
    readCardBillPaymentGeneration(client, householdId, id, generation),
    allRows((first, last) =>
      client
        .from('card_payment_versions_read')
        .select('payment_version,card_bill_id,transfer_link_id,kind,created_at')
        .eq('household_id', householdId)
        .eq('payment_id', id)
        .order('payment_version', { ascending: false })
        .range(first, last),
    ),
    status === 'PROVISIONAL'
      ? allRows((first, last) =>
          client
            .from('payment_allocations_read')
            .select('card_bill_item_id,cents,financed_a,financed_b')
            .eq('household_id', householdId)
            .eq('payment_id', id)
            .eq('payment_version', generation)
            .order('id')
            .range(first, last),
        )
      : [],
    status === 'PROVISIONAL'
      ? readProvisionalPaymentCredit(client, householdId, id, generation)
      : null,
  ]);
  if (
    !snapshot ||
    !events ||
    !projected ||
    (status === 'PROVISIONAL' && snapshot.allocations.length > 0 && !projection) ||
    snapshot.transactionId !== payment.transaction_id ||
    snapshot.amountCents !== payment.amount
  )
    return null;

  const projectedByItem = new Map(projected.map((row) => [row.card_bill_item_id, row]));
  const centPair = z.tuple([incomeSchema.shape.cents, incomeSchema.shape.cents]);
  const allocations = [];
  for (const item of snapshot.allocations) {
    const current = projectedByItem.get(item.itemId);
    const pair = centPair.safeParse(
      status === 'PROVISIONAL' ? [current?.financed_a, current?.financed_b] : item.financed,
    );
    if (!pair.success) return null;
    const [a, b] = pair.data.map(BigInt);
    const amount = a + b;
    if (amount > BigInt(item.cents)) return null;
    if (amount === 0n) continue;
    allocations.push({
      obligationId: item.obligationId,
      itemId: item.itemId,
      description: typeof item.description === 'string' ? item.description : 'Compra vinculada',
      cents: amount.toString(),
      financed: pair.data,
    });
  }
  return {
    snapshot,
    events,
    pendingContributions: projection?.pending_contributions ?? snapshot.pendingContributions,
    breakdown: {
      amount: snapshot.amountCents,
      date: payment.posting_date,
      paidOn: snapshot.paidOn,
      accountType: snapshot.evidence.accountType,
      members: snapshot.members,
      contributions: snapshot.contributions,
      funding: projection ? (projection.funding ?? undefined) : snapshot.funding,
      allocations,
      credits: projection?.credits ?? snapshot.credits,
    },
  };
}

export async function readCardBillPaymentInputs(
  client: SupabaseClient<Database>,
  householdId: string,
  bill: Pick<CardBill, 'id' | 'accountId'>,
) {
  const [stateResult, rawTargets, rawLinks, rawPayments] = await Promise.all([
    client
      .from('card_bill_payment_states_read')
      .select('paid_cents,reserved_cents,open_cents,pending_cents')
      .eq('household_id', householdId)
      .eq('bill_id', bill.id)
      .maybeSingle(),
    allRows((first, last) =>
      client
        .from('card_bill_payment_targets_read')
        .select('item_id,obligation_id,description,open_cents')
        .eq('household_id', householdId)
        .eq('bill_id', bill.id)
        .order('item_id', { nullsFirst: false })
        .range(first, last),
    ),
    allRows((first, last) =>
      client
        .from('transfer_links_read')
        .select('id,version,outgoing,incoming')
        .eq('household_id', householdId)
        .eq('kind', 'CARD_PAYMENT')
        .neq('state', 'REVERSED')
        .or(`incoming_transaction_id.is.null,incoming->>accountId.eq.${bill.accountId}`)
        .order('created_at', { ascending: false })
        .order('id')
        .range(first, last),
    ),
    allRows((first, last) =>
      client
        .from('payments_read')
        .select('id,version,status,transaction_id,card_bill_id,amount,paid_on')
        .eq('household_id', householdId)
        .not('card_bill_id', 'is', null)
        .order('created_at', { ascending: false })
        .order('id')
        .range(first, last),
    ),
  ]);
  const state = stateSchema.safeParse(stateResult.data);
  const targetRows = z.array(targetSchema).safeParse(rawTargets);
  const links = z.array(transferSchema).safeParse(rawLinks);
  const payments = z.array(paymentSchema).safeParse(rawPayments);
  if (
    stateResult.error ||
    !state.success ||
    !targetRows.success ||
    !links.success ||
    !payments.success
  )
    return null;
  const byTransaction = new Map(payments.data.map((payment) => [payment.transaction_id, payment]));
  const targets = targetRows.data.map((row) => ({
    itemId: row.item_id,
    description: row.description,
    openCents: row.open_cents,
    classified: row.obligation_id !== null,
  }));
  const eligibleItems = new Set(targets.filter((row) => row.classified).map((row) => row.itemId));
  const usableLinks = links.data.filter(({ outgoing, incoming }) => {
    if (incoming && incoming.accountId !== bill.accountId) return false;
    if (!outgoing) return incoming !== null;
    if (
      outgoing.accountType === 'CREDIT_CARD' ||
      outgoing.direction !== 'OUT' ||
      outgoing.importUndoneAt
    )
      return false;
    const payment = byTransaction.get(outgoing.id);
    return !payment || payment.card_bill_id === bill.id || payment.status === 'REVERSED';
  });

  const linkedOrigins = usableLinks
    .filter(({ outgoing }) => outgoing !== null)
    .map(({ outgoing }) => outgoing!.id);
  const matchingIds = new Set(linkedOrigins);
  const possibleProof = new Set<string>();
  for (let first = 0; first < linkedOrigins.length; first += 100) {
    const group = linkedOrigins.slice(first, first + 100);
    const proof = await allRows((from, last) =>
      client
        .from('review_transactions_history_read')
        .select('canonical_id,id')
        .eq('household_id', householdId)
        .in('canonical_id', group)
        .eq('direction', 'OUT')
        .eq('status', 'POSTED')
        .neq('source', 'MANUAL')
        .is('import_undone_at', null)
        .not('cents', 'is', null)
        .order('id')
        .range(from, last),
    );
    if (!proof) return null;
    for (const row of proof) if (row.canonical_id) possibleProof.add(row.canonical_id);
  }

  const origins = usableLinks.map(({ id, version, outgoing, incoming }) => ({
    transferId: id,
    transferVersion: version,
    transactionId: outgoing?.id ?? null,
    description: outgoing?.description ?? incoming?.description ?? 'Transferência de cartão',
    amountCents: outgoing?.cents ?? null,
    paidOn: outgoing?.date ?? null,
    confirmable: outgoing?.accountType === 'CASH' || (!!outgoing && possibleProof.has(outgoing.id)),
    accountType: outgoing?.accountType === 'CREDIT_CARD' ? undefined : outgoing?.accountType,
  }));
  const history = payments.data.filter((p) => p.card_bill_id === bill.id);
  const editable = payments.data.filter((p) =>
    p.status === 'REVERSED' ? matchingIds.has(p.transaction_id) : p.card_bill_id === bill.id,
  );
  // A reviewed or reversed generation keeps its original bill and transfer in the snapshot.
  const pending = await Promise.all(
    editable.map(async (p) => ({
      payment: p,
      snapshot: await readCardBillPaymentGeneration(
        client,
        householdId,
        p.id,
        p.status === 'REVERSED' ? p.version - 1 : p.version,
      ),
    })),
  );
  if (pending.some(({ snapshot }) => !snapshot)) return null;
  const pendingPayments = pending.flatMap(({ payment, snapshot }) => {
    if (!snapshot || (payment.status === 'CONFIRMED' && snapshot.pendingTargets.length === 0))
      return [];
    const current = usableLinks.find((link) => link.id === snapshot.transferId);
    return [
      {
        id: payment.id,
        version: payment.version,
        status: payment.status,
        transferId: snapshot.transferId,
        transferVersion: current?.version ?? snapshot.transferVersion,
        transactionId: snapshot.transactionId,
        description: current?.outgoing?.description ?? 'Saída registrada',
        paidOn: snapshot.paidOn,
        postingDate: snapshot.postingDate,
        amountCents: snapshot.amountCents,
        contributions: snapshot.contributions,
        borrowedContributions: snapshot.funding?.contributions,
        pendingTargets: snapshot.pendingTargets.map((target) => ({
          itemId: target.itemId,
          cents: target.cents,
          eligible:
            target.itemId === null ? eligibleItems.size > 0 : eligibleItems.has(target.itemId),
        })),
      },
    ];
  });
  return { state: state.data, origins, targets, history, pendingPayments };
}
