import { Icon } from '@/components/ui/icon';
import { PageHeader } from '@/components/page-layout';
import {
  financialEvidencePage,
  FinancialEvidenceSection,
} from '@/components/financial-evidence/financial-evidence-section';
import { notFound } from 'next/navigation';
import { PrivateLink as Link } from '@/components/private-link';
import { z } from 'zod';
import { privatePage } from '@/server/auth/access';
import { auditLabel, auditReturn } from '@/domain/audit';
import { shellQuery } from '@/domain/navigation';
import { bankReconciliationPreviewSchema } from '@/domain/bank-reconciliation';
import { bankReconciliationReversalPreviewSchema } from '@/domain/bank-reconciliation-reversal';
import { BankReconciliationReversalImpact } from '@/app/app/conciliacao/reversoes/[paymentId]/reversal-summary';
import { bankDifferencePreviewSchema } from '@/domain/bank-difference';
import { evidenceKindSchema, evidenceLabels } from '@/domain/payment-match';
import type { Json } from '@/server/db/database.types';
import { incomeDataSchema, incomeSchema } from '@/domain/money/income';
import { civilDate, formatCivil, formatPeriod } from '@/domain/dates/civil';
import { MoneyValue } from '@/components/financial-fields';
import { approvalSchema } from '@/domain/money/responsibility';
import { PurchaseSummary } from '@/components/purchase-summary';
import { accountSchema, categorySchema, manualEntrySchema } from '@/domain/manual-entry';
import { readManualCatalog } from '@/server/manual-catalog';
import { ManualSummary, accountTypeLabels, categoryKindLabels } from '@/components/manual-summary';
import {
  buildPaymentBreakdown,
  paymentPreviewSchema,
  paymentStatusSchema,
  type PaymentBreakdown,
} from '@/domain/money/payments';
import { PaymentSummary } from '@/components/payment-summary';
import { openingSchema } from '@/domain/money/opening';
import { OpeningSummary } from '@/components/opening-summary';
import { connectionFields, connectionModeLabels } from '@/domain/connections';
import { importCountsSchema } from '@/domain/imports';
import { ReviewAudit } from '@/app/app/lancamentos/review-summary';
import { RuleAudit } from '@/app/app/configuracoes/regras/rule-summary';
import { TransferAudit } from '@/app/app/lancamentos/transfer-summary';
import { DuplicateAudit } from '@/app/app/lancamentos/duplicate-summary';
import { cardPurchasePlanTermsSchema } from '@/domain/card-purchase-plans';
import { cashLoanPreviewSchema } from '@/domain/cash-loans';
import { thirdPartyCardPreviewSchema } from '@/domain/third-party-card';
import { debtAgreementPreviewSchema } from '@/domain/debt-agreement';
import { purchaseFundingPreviewSchema } from '@/domain/purchase-funding';
import { PurchaseFundingImpact } from '@/app/app/compromissos/[obligationId]/purchase-funding-summary';
import { recurrenceCents, recurrenceRevisionPreview, recurrenceSchema } from '@/domain/recurrences';
import { RevisionPreview } from '@/app/app/compromissos/recorrencias/[id]/revision-preview';
import {
  reimbursementPreviewSchema,
  reimbursementReversalSchema,
} from '@/app/app/acerto/reembolsos/reimbursement-contract';
import { SettlementAmount } from '@/app/app/acerto/monthly-settlement-summary';
import { PeriodClosureAudit } from './period-closure-audit';

function name(value: Json | undefined) {
  if (value && typeof value === 'object' && !Array.isArray(value) && typeof value.name === 'string')
    return value.name;
  return 'Não disponível';
}
export default async function AuditDetail({
  params,
  searchParams,
}: {
  params: Promise<{ eventId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const { eventId } = await params;
  const search = await searchParams;
  const historyReturn = auditReturn(search.voltar);
  const evidenceQuery = new URLSearchParams(shellQuery(search));
  if (typeof search.voltar === 'string') evidenceQuery.set('voltar', historyReturn);
  if (!z.uuid().safeParse(eventId).success) notFound();
  const { data, error } = await client
    .from('audit_events')
    .select('action,entity_id,changes,reason,created_at,reverses')
    .eq('household_id', membership.household_id)
    .eq('id', eventId)
    .maybeSingle();
  if (error) throw new Error('HISTORY_UNAVAILABLE');
  if (!data) notFound();
  const changes =
    data.changes && typeof data.changes === 'object' && !Array.isArray(data.changes)
      ? data.changes
      : {};
  const reimbursement =
    data.action === 'reimbursement.record'
      ? reimbursementPreviewSchema.safeParse(changes.after)
      : data.action === 'reimbursement.reverse'
        ? reimbursementReversalSchema.safeParse(changes.after)
        : null;
  const evidence = z
    .object({
      obligationId: z.uuid(),
      kind: evidenceKindSchema,
      version: z.number().int().positive(),
    })
    .safeParse(changes.after);
  const allocationRecorded = ['reconciliation.record', 'reconciliation.cash_record'].includes(
    data.action,
  );
  const allocationReversed = ['reconciliation.reverse', 'reconciliation.cash_reverse'].includes(
    data.action,
  );
  const reconciled = allocationRecorded
    ? bankReconciliationPreviewSchema.safeParse(changes.after)
    : null;
  const reconciledReversal = allocationReversed
    ? bankReconciliationReversalPreviewSchema.safeParse(changes.after)
    : null;
  const difference =
    data.action === 'reconciliation.explain'
      ? bankDifferencePreviewSchema.safeParse(changes.after)
      : null;
  const evidenceChange = z
    .object({
      targetKind: z.enum(['OBLIGATION', 'PAYMENT', 'JUSTIFICATION']),
      targetId: z.uuid(),
      version: z.number().int().positive(),
      state: z.enum(['ACTIVE', 'DELETE_PENDING', 'DELETED']),
    })
    .safeParse(changes.after);
  const incomeAfter = incomeDataSchema.safeParse(changes.after);
  const incomeBefore = z
    .object({ cents: incomeSchema.shape.cents.nullable() })
    .safeParse(changes.before);
  const purchase = approvalSchema.safeParse(changes.after);
  const plan = cardPurchasePlanTermsSchema.strip().safeParse(changes.after);
  const loan =
    data.action === 'cash_loan.create' ? cashLoanPreviewSchema.safeParse(changes.after) : null;
  const thirdPartyCard =
    data.action === 'third_party_card.create'
      ? thirdPartyCardPreviewSchema.safeParse(changes.after)
      : null;
  const debtChange = ['debt.renegotiate', 'debt.forgive', 'debt.cancel'].includes(data.action)
    ? debtAgreementPreviewSchema.safeParse(changes.after)
    : null;
  const fundingChange = data.action.startsWith('funding.')
    ? purchaseFundingPreviewSchema.safeParse(changes.after)
    : null;
  const recurrence = recurrenceSchema.strip().safeParse(changes.after);
  const revision = recurrenceRevisionPreview.safeParse(changes.after);
  const reportShape = z.object({ paidOn: civilDate, cents: recurrenceCents });
  const report = reportShape.safeParse(changes.after);
  const previousReport = reportShape.safeParse(changes.before);
  const monthEntryShape = z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('LIMIT'),
      period: incomeSchema.shape.period,
      categoryId: z.uuid(),
      cents: incomeSchema.shape.cents,
    }),
    z.object({
      kind: z.literal('INCOME'),
      period: incomeSchema.shape.period,
      description: z.string().min(1),
      expectedOn: civilDate,
      cents: recurrenceCents,
    }),
  ]);
  const monthEntry = monthEntryShape.safeParse(changes.after);
  const previousMonthEntry = monthEntryShape.safeParse(changes.before);
  const changesAfterCategory =
    monthEntry.success && monthEntry.data.kind === 'LIMIT' ? monthEntry.data.categoryId : null;
  const charge = z
    .object({ period: incomeSchema.shape.period, cents: recurrenceCents })
    .safeParse(changes.after);
  const previousCharge = z.object({ cents: recurrenceCents.nullable() }).safeParse(changes.before);
  const adjustmentBill = z.uuid().safeParse(changes.billId);
  const account = accountSchema.safeParse(changes.after);
  const category = categorySchema
    .partial({ kind: true })
    .extend({ archived: z.boolean() })
    .safeParse(changes.after);
  const manual = manualEntrySchema.safeParse(changes.after);
  let payment: PaymentBreakdown | null = null;
  if (data.action === 'payment.record')
    try {
      payment = buildPaymentBreakdown(changes.after);
    } catch {
      payment = null;
    }
  const paymentState = z.object({ status: paymentStatusSchema }).safeParse(changes.after);
  const opening = openingSchema.safeParse(changes.after);
  const connection = connectionFields
    .extend({
      mode: z.enum(['mock', 'sandbox', 'personal']),
      ownerId: z.uuid(),
      connectorId: z.number().int().nonnegative(),
    })
    .safeParse(changes.after);
  const alias = z
    .object({ connectionId: z.uuid(), accountId: z.uuid(), externalAccountId: z.string().min(1) })
    .safeParse(changes.after);
  const aliasBefore = z
    .object({
      aliasId: z.uuid(),
      connectionId: z.uuid(),
      accountId: z.uuid(),
      externalAccountId: z.string().min(1),
    })
    .safeParse(changes.before);
  const imported = importCountsSchema.safeParse(changes.after);
  const fileStateSchema = z.object({
    state: z.enum(['APPLYING', 'COMPLETE', 'UNDONE']),
    nextOrdinal: z.number().int().positive(),
    inserted: z.number().int().nonnegative(),
    unchanged: z.number().int().nonnegative(),
    review: z.number().int().nonnegative(),
    candidates: z.number().int().nonnegative(),
  });
  const fileImport = z
    .object({ accountId: z.uuid(), format: z.enum(['CSV', 'OFX']), after: fileStateSchema })
    .safeParse(changes);
  const connectionStateSchema = z.object({
    status: z.enum(['ACTIVE', 'PAUSED']),
    consentExpiresAt: z.iso.datetime({ offset: true }).nullable().optional(),
    lastErrorCode: z.string().nullable().optional(),
    failureKind: z.enum(['BLOCKED', 'TRANSIENT']).nullable().optional(),
  });
  const connectionBefore = connectionStateSchema.safeParse(changes.before);
  const connectionAfter = connectionStateSchema.safeParse(changes.after);
  const reversal = z
    .object({
      date: civilDate,
      amount: paymentPreviewSchema.shape.amount,
      members: paymentPreviewSchema.shape.members,
      credits: paymentPreviewSchema.shape.credits,
    })
    .safeParse(changes.after);
  const catalog =
    data.action === 'transaction.manual' ||
    data.action === 'monthly_plan.limit' ||
    data.action === 'transaction.classify' ||
    data.action.startsWith('classification_rule.') ||
    data.action.startsWith('transfer.') ||
    ['transaction.merge', 'transaction.duplicate_distinct', 'transaction.merge_reverse'].includes(
      data.action,
    ) ||
    data.action === 'connection.alias' ||
    data.action === 'connection.reconnect' ||
    data.action === 'import.file' ||
    data.action === 'undo.file'
      ? await readManualCatalog(client, membership.household_id)
      : null;
  const people =
    data.action === 'income.confirm' ||
    data.action === 'recurrence.revise' ||
    data.action === 'commitment.create' ||
    data.action === 'account.create' ||
    fundingChange?.success ||
    data.action.startsWith('payment.') ||
    allocationReversed ||
    data.action.startsWith('opening.') ||
    data.action === 'connection.register'
      ? await client
          .from('household_members')
          .select('id,profiles!household_members_user_id_fkey(display_name)')
          .order('member_order')
          .eq('household_id', membership.household_id)
      : null;
  const person = incomeAfter.success
    ? people?.data?.find((item) => item.id === incomeAfter.data.memberId)
    : null;
  const memberName = (id: string) =>
    people?.data?.find((item) => item.id === id)?.profiles.display_name ??
    'Integrante indisponível';
  return (
    <section className="section-group stack">
      <PageHeader title="Detalhe da alteração" />
      <p>
        Registrada em{' '}
        {new Intl.DateTimeFormat('pt-BR', {
          dateStyle: 'short',
          timeStyle: 'short',
          timeZone: 'America/Fortaleza',
        }).format(new Date(data.created_at))}{' '}
        (Fortaleza).
      </p>
      <p>Motivo: {data.reason}</p>
      {data.reverses && (
        <p>Esta alteração reverte um evento anterior. O histórico original foi preservado.</p>
      )}
      {data.action === 'household.rename' ? (
        <dl>
          <dt>Nome anterior</dt>
          <dd>{name(changes.before)}</dd>
          <dt>Nome depois da alteração</dt>
          <dd>{name(changes.after)}</dd>
        </dl>
      ) : [
          'transaction.merge',
          'transaction.duplicate_distinct',
          'transaction.merge_reverse',
        ].includes(data.action) ? (
        <DuplicateAudit
          action={data.action}
          changes={data.changes}
          entityId={data.entity_id}
          catalog={catalog}
          query=""
        />
      ) : data.action.startsWith('transfer.') ? (
        <TransferAudit changes={data.changes} catalog={catalog} shell="" />
      ) : data.action === 'period.close' || data.action === 'period.reopen' ? (
        <PeriodClosureAudit
          action={data.action}
          after={changes.after}
          client={client}
          eventId={eventId}
          reverses={data.reverses}
          search={search}
        />
      ) : reimbursement ? (
        reimbursement.success && reimbursement.data.id === data.entity_id ? (
          <section className="stack">
            <h2>{auditLabel(data.action)}</h2>
            <p>
              Caixa em {formatCivil(reimbursement.data.paidOn)} · Data contábil{' '}
              {formatCivil(
                'reversalDate' in reimbursement.data
                  ? reimbursement.data.reversalDate
                  : reimbursement.data.postingDate,
              )}
            </p>
            <dl className="purchase-totals">
              <SettlementAmount label="Valor transferido" cents={reimbursement.data.amountCents} />
              <SettlementAmount
                label={
                  'reversalDate' in reimbursement.data
                    ? 'Valor da baixa revertida'
                    : 'Valor baixado no acerto'
                }
                cents={reimbursement.data.appliedCents}
              />
              {reimbursement.data.excessCents !== '0' && (
                <SettlementAmount
                  label="Excedente registrado"
                  cents={reimbursement.data.excessCents}
                />
              )}
            </dl>
            <Link
              className="action-link"
              href={`/app/acerto/reembolsos/${data.entity_id}?${shellQuery(search)}`}
            >
              Ver reembolso do casal
            </Link>
            {data.reverses && (
              <Link
                className="action-link"
                href={`/app/configuracoes/historico/${data.reverses}?${evidenceQuery}`}
              >
                Ver confirmação original
              </Link>
            )}
          </section>
        ) : (
          <p role="alert">Não foi possível ler os valores do reembolso registrado.</p>
        )
      ) : data.action.startsWith('classification_rule.') ? (
        <RuleAudit action={data.action} changes={data.changes} catalog={catalog} shell="" />
      ) : data.action === 'transaction.classify' ? (
        <ReviewAudit changes={data.changes} catalog={catalog} shell="" />
      ) : data.action === 'sharing.accept' ? (
        <p>O integrante confirmou a política de compartilhamento da família.</p>
      ) : data.action === 'connection.register' ? (
        connection.success ? (
          <div data-testid="connection-audit">
            <p>
              Espaço {connection.data.slot} ·{' '}
              {people?.data?.find((person) => person.id === connection.data.ownerId)?.profiles
                .display_name ?? 'Integrante indisponível'}
              .
            </p>
            <p>Origem: {connectionModeLabels[connection.data.mode]}.</p>
            <p>
              Identificador da conexão:{' '}
              <code className="[overflow-wrap:anywhere]">{connection.data.itemId}</code>.
            </p>
            <p>Conector verificado: {connection.data.connectorId}.</p>
          </div>
        ) : (
          <p role="alert">Não foi possível ler a configuração desta conexão.</p>
        )
      ) : ['connection.pause', 'connection.verify', 'connection.resume'].includes(data.action) ? (
        connectionBefore.success && connectionAfter.success ? (
          <div data-testid="connection-state-audit">
            <dl>
              <dt>Situação anterior no aplicativo</dt>
              <dd>{connectionBefore.data.status === 'ACTIVE' ? 'Ativa' : 'Pausada'}</dd>
              <dt>Situação após a alteração</dt>
              <dd>{connectionAfter.data.status === 'ACTIVE' ? 'Ativa' : 'Pausada'}</dd>
              {connectionAfter.data.consentExpiresAt !== undefined && (
                <>
                  <dt>Validade informada da autorização</dt>
                  <dd>
                    {connectionAfter.data.consentExpiresAt
                      ? new Intl.DateTimeFormat('pt-BR', {
                          dateStyle: 'short',
                          timeStyle: 'short',
                          timeZone: 'America/Fortaleza',
                        }).format(new Date(connectionAfter.data.consentExpiresAt))
                      : 'Não informada'}
                  </dd>
                </>
              )}
              {connectionAfter.data.lastErrorCode !== undefined && (
                <>
                  <dt>Resultado observado</dt>
                  <dd>
                    {connectionAfter.data.lastErrorCode
                      ? connectionAfter.data.failureKind === 'TRANSIENT'
                        ? 'Falha temporária; aguarde nova tentativa.'
                        : 'Ação necessária antes de buscar dados.'
                      : 'Sem impedimento registrado nesta verificação.'}
                  </dd>
                </>
              )}
            </dl>
            <p>
              O histórico foi preservado. Pausar no aplicativo não revoga a autorização externa.
            </p>
          </div>
        ) : (
          <p role="alert">Não foi possível ler a situação registrada desta conexão.</p>
        )
      ) : data.action === 'connection.alias' ? (
        alias.success ? (
          <dl data-testid="connection-alias-audit">
            <dt>Conta do aplicativo</dt>
            <dd>
              {catalog?.accounts.find((account) => account.id === alias.data.accountId)?.name ??
                'Conta indisponível'}
            </dd>
            <dt>Conexão no aplicativo</dt>
            <dd>
              <code className="[overflow-wrap:anywhere]">{alias.data.connectionId}</code>
            </dd>
            <dt>Referência externa</dt>
            <dd>
              <code className="[overflow-wrap:anywhere]">{alias.data.externalAccountId}</code>
            </dd>
          </dl>
        ) : (
          <p role="alert">Não foi possível ler a correspondência desta conta.</p>
        )
      ) : data.action === 'connection.reconnect' ? (
        alias.success &&
        aliasBefore.success &&
        aliasBefore.data.accountId === alias.data.accountId ? (
          <dl data-testid="connection-reconnect-audit">
            <dt>Conta do aplicativo preservada</dt>
            <dd>
              {catalog?.accounts.find((account) => account.id === alias.data.accountId)?.name ??
                'Conta indisponível'}
            </dd>
            <dt>Referência externa anterior</dt>
            <dd>
              <code className="[overflow-wrap:anywhere]">{aliasBefore.data.externalAccountId}</code>
            </dd>
            <dt>Referência externa após reconexão</dt>
            <dd>
              <code className="[overflow-wrap:anywhere]">{alias.data.externalAccountId}</code>
            </dd>
            <dt>Conexão anterior</dt>
            <dd>
              <code className="[overflow-wrap:anywhere]">{aliasBefore.data.connectionId}</code>
            </dd>
            <dt>Conexão após reconexão</dt>
            <dd>
              <code className="[overflow-wrap:anywhere]">{alias.data.connectionId}</code>
            </dd>
          </dl>
        ) : (
          <p role="alert">Não foi possível ler a reconexão desta conta.</p>
        )
      ) : data.action === 'import.file' || data.action === 'undo.file' ? (
        fileImport.success ? (
          <div data-testid="file-import-audit">
            <p>
              Conta:{' '}
              {catalog?.accounts.find((account) => account.id === fileImport.data.accountId)
                ?.name ?? 'Conta indisponível'}{' '}
              · origem {fileImport.data.format}.
            </p>
            <p>
              Situação após a alteração:{' '}
              {
                { APPLYING: 'Em andamento', COMPLETE: 'Concluída', UNDONE: 'Desfeita' }[
                  fileImport.data.after.state
                ]
              }
              .
            </p>
            <p>
              {fileImport.data.after.inserted} novos, {fileImport.data.after.unchanged} já
              conhecidos, {fileImport.data.after.review} em revisão e{' '}
              {fileImport.data.after.candidates} possíveis coincidências.
            </p>
            <p>
              Registros anteriores e histórico de origem foram preservados. Importar não confirma
              pagamentos nem altera o saldo informado.
            </p>
            {z.uuid().safeParse(data.entity_id).success && (
              <Link
                className="action-link icon-action"
                href={`/app/importacoes/${data.entity_id}`}
                aria-label="Ver resumo da importação"
                title="Ver resumo da importação"
              >
                <Icon name="eye" />
              </Link>
            )}
          </div>
        ) : (
          <p role="alert">Não foi possível ler o registro desta importação de arquivo.</p>
        )
      ) : data.action === 'connection.import' ? (
        imported.success ? (
          <div data-testid="connection-import-audit">
            <p>
              {imported.data.inserted} novos, {imported.data.unchanged} já conhecidos,{' '}
              {imported.data.review} em revisão e {imported.data.bills} faturas.
            </p>
            <p>Importação de evidências; nenhum pagamento confirmado por este comando.</p>
          </div>
        ) : (
          <p role="alert">Não foi possível ler o resumo deste lote.</p>
        )
      ) : data.action === 'income.confirm' ? (
        incomeAfter.success && incomeBefore.success ? (
          <dl>
            <dt>Integrante</dt>
            <dd>{person?.profiles.display_name ?? 'Não disponível'}</dd>
            <dt>Competência</dt>
            <dd>{formatPeriod(incomeAfter.data.period.slice(0, 7))}</dd>
            <dt>Renda anterior</dt>
            <dd>
              <MoneyValue cents={incomeBefore.data.cents} />
            </dd>
            <dt>Renda confirmada após a alteração</dt>
            <dd data-testid="income-after">
              <MoneyValue cents={incomeAfter.data.cents} />
            </dd>
          </dl>
        ) : (
          <p role="alert">Não foi possível ler os valores desta alteração.</p>
        )
      ) : data.action === 'cash_loan.create' ? (
        loan?.success && z.uuid().safeParse(data.entity_id).success ? (
          <div className="stack">
            <h2>Empréstimo registrado</h2>
            <dl className="summary-grid">
              <div>
                <dt>Empréstimo</dt>
                <dd>{loan.data.payload.description}</dd>
              </div>
              <div>
                <dt>Saldo registrado</dt>
                <dd>
                  <MoneyValue cents={loan.data.outstandingCents} />
                </dd>
              </div>
              <div>
                <dt>Primeiro vencimento</dt>
                <dd>{formatCivil(loan.data.firstDueDate)}</dd>
              </div>
              <div>
                <dt>Último vencimento</dt>
                <dd>{formatCivil(loan.data.lastDueDate)}</dd>
              </div>
            </dl>
            {loan.data.payload.receipt.kind === 'OPENING' && <p>Histórico anterior ao sistema.</p>}
            <Link
              className="action-link"
              href={`/app/compromissos/terceiros/${data.entity_id}?${shellQuery(search)}`}
            >
              Ver empréstimo
            </Link>
          </div>
        ) : (
          <p role="alert">Não foi possível ler os dados do empréstimo.</p>
        )
      ) : fundingChange ? (
        fundingChange.success ? (
          <div className="stack">
            <h2>{fundingChange.data.after.description}</h2>
            <PurchaseFundingImpact
              preview={fundingChange.data}
              names={[
                memberName(fundingChange.data.after.members[0]),
                memberName(fundingChange.data.after.members[1]),
              ]}
            />
            <Link
              className="action-link"
              href={`/app/compromissos/${fundingChange.data.after.id}?${shellQuery(search)}`}
            >
              Ver compra
            </Link>
          </div>
        ) : (
          <p role="alert">Não foi possível ler a alteração da origem financiada.</p>
        )
      ) : debtChange ? (
        debtChange.success ? (
          <div className="stack">
            <h2>{auditLabel(data.action)}</h2>
            <p>{debtChange.data.description}</p>
            <dl className="summary-grid">
              <div>
                <dt>Data do ajuste</dt>
                <dd>{formatCivil(debtChange.data.payload.adjustmentDate)}</dd>
              </div>
              <div>
                <dt>Saldo anterior</dt>
                <dd>
                  <MoneyValue cents={debtChange.data.previousOpenCents} />
                </dd>
              </div>
              <div>
                <dt>Pagamentos registrados no app</dt>
                <dd>
                  <MoneyValue cents={debtChange.data.paidCents} />
                </dd>
              </div>
              <div>
                <dt>Novo saldo</dt>
                <dd>
                  <MoneyValue cents={debtChange.data.nextOpenCents} />
                </dd>
              </div>
              {debtChange.data.payload.action === 'RENEGOTIATE' && (
                <>
                  <div>
                    <dt>Acréscimo</dt>
                    <dd>
                      <MoneyValue cents={debtChange.data.payload.chargesCents} />
                    </dd>
                  </div>
                  <div>
                    <dt>Desconto</dt>
                    <dd>
                      <MoneyValue cents={debtChange.data.payload.discountCents} />
                    </dd>
                  </div>
                </>
              )}
            </dl>
            <Link
              className="action-link"
              href={`/app/compromissos/terceiros/acordos/${debtChange.data.payload.debtId}?${shellQuery(search)}`}
            >
              Ver acordos
            </Link>
          </div>
        ) : (
          <p role="alert">Não foi possível ler a alteração do acordo.</p>
        )
      ) : data.action === 'third_party_card.create' ? (
        thirdPartyCard?.success && z.uuid().safeParse(data.entity_id).success ? (
          <div className="stack">
            <h2>{thirdPartyCard.data.payload.description}</h2>
            <dl className="summary-grid">
              <div>
                <dt>Valor da compra</dt>
                <dd>
                  <MoneyValue cents={thirdPartyCard.data.acquisition.totalCents} />
                </dd>
              </div>
              <div>
                <dt>Última parcela da compra</dt>
                <dd>{formatCivil(thirdPartyCard.data.acquisition.lastDueDate)}</dd>
              </div>
              <div>
                <dt>Total a reembolsar</dt>
                <dd>
                  <MoneyValue cents={thirdPartyCard.data.repayment.totalCents} />
                </dd>
              </div>
              <div>
                <dt>Último reembolso</dt>
                <dd>{formatCivil(thirdPartyCard.data.repayment.lastDueDate)}</dd>
              </div>
            </dl>
            <Link
              className="action-link"
              href={`/app/compromissos/terceiros/cartoes/${data.entity_id}?${shellQuery(search)}`}
            >
              Ver cartão de terceiro
            </Link>
          </div>
        ) : (
          <p role="alert">Não foi possível ler a compra no cartão de terceiro.</p>
        )
      ) : data.action === 'card_purchase.create' ? (
        plan.success && z.uuid().safeParse(data.entity_id).success ? (
          <div className="stack">
            <dl className="summary-grid">
              <div>
                <dt>Compra</dt>
                <dd>{plan.data.description}</dd>
              </div>
              <div>
                <dt>Data da compra</dt>
                <dd>{formatCivil(plan.data.contractDate)}</dd>
              </div>
              <div>
                <dt>Total informativo</dt>
                <dd>
                  <MoneyValue cents={plan.data.totalCents} />
                </dd>
              </div>
              <div>
                <dt>Parcelas</dt>
                <dd>{plan.data.installmentCount}</dd>
              </div>
            </dl>
            <Link className="action-link" href={`/app/contas/parcelamentos/${data.entity_id}`}>
              Ver parcelamento
            </Link>
          </div>
        ) : (
          <p role="alert">Não foi possível ler os dados do parcelamento.</p>
        )
      ) : data.action === 'monthly_plan.limit' || data.action === 'monthly_plan.expected_income' ? (
        monthEntry.success ? (
          <div className="stack">
            <dl className="summary-grid">
              <div>
                <dt>Competência</dt>
                <dd>{formatPeriod(monthEntry.data.period.slice(0, 7))}</dd>
              </div>
              {monthEntry.data.kind === 'LIMIT' ? (
                <div>
                  <dt>Categoria</dt>
                  <dd>
                    {catalog?.categories.find(({ id }) => id === changesAfterCategory)?.name ??
                      'Categoria indisponível'}
                  </dd>
                </div>
              ) : (
                <div>
                  <dt>Receita prevista para {formatCivil(monthEntry.data.expectedOn)}</dt>
                  <dd>{monthEntry.data.description}</dd>
                </div>
              )}
              {previousMonthEntry.success && (
                <div>
                  <dt>Valor anterior</dt>
                  <dd>
                    <MoneyValue cents={previousMonthEntry.data.cents} />
                  </dd>
                </div>
              )}
              <div>
                <dt>Valor registrado</dt>
                <dd>
                  <MoneyValue cents={monthEntry.data.cents} />
                </dd>
              </div>
            </dl>
            <Link
              className="action-link"
              href={'/app/compromissos/orcamento?periodo=' + monthEntry.data.period.slice(0, 7)}
            >
              Ver orçamento
            </Link>
          </div>
        ) : (
          <p role="alert">Não foi possível ler o registro de planejamento.</p>
        )
      ) : data.action === 'evidence.confirm' || data.action === 'evidence.delete' ? (
        evidenceChange.success ? (
          <dl className="summary-grid">
            <div>
              <dt>Vínculo</dt>
              <dd>
                {evidenceChange.data.targetKind === 'OBLIGATION'
                  ? 'Obrigação'
                  : evidenceChange.data.targetKind === 'PAYMENT'
                    ? 'Pagamento'
                    : 'Justificativa de conciliação'}
              </dd>
            </div>
            <div>
              <dt>Versão</dt>
              <dd>{evidenceChange.data.version}</dd>
            </div>
          </dl>
        ) : (
          <p role="alert">Não foi possível ler a alteração do comprovante.</p>
        )
      ) : allocationReversed ? (
        reconciledReversal?.success ? (
          <div className="stack">
            <h2>{auditLabel(data.action)}</h2>
            <BankReconciliationReversalImpact
              preview={reconciledReversal.data}
              names={[
                memberName(reconciledReversal.data.members[0]),
                memberName(reconciledReversal.data.members[1]),
              ]}
            />
            <Link
              className="action-link"
              href={`/app/acerto/pagamentos/${reconciledReversal.data.payload.paymentId}?${shellQuery(search)}`}
            >
              Ver pagamento e comprovantes
            </Link>
            {data.reverses && (
              <Link
                className="action-link"
                href={`/app/configuracoes/historico/${data.reverses}?${evidenceQuery}`}
              >
                Ver registro original
              </Link>
            )}
          </div>
        ) : (
          <p role="alert">Não foi possível ler a reversão registrada.</p>
        )
      ) : data.action === 'reconciliation.explain' ? (
        difference?.success ? (
          <div className="stack">
            <p>
              {difference.data.after.status === 'COMPLETE' ? 'Explicação completa' : 'A esclarecer'}
            </p>
            <dl className="summary-grid">
              <div>
                <dt>Valor previsto originalmente</dt>
                <dd>
                  <MoneyValue cents={difference.data.after.originalCents} />
                </dd>
              </div>
              <div>
                <dt>Valor regular</dt>
                <dd>
                  <MoneyValue cents={difference.data.after.regularCents} />
                </dd>
              </div>
              <div>
                <dt>Devido ajustado</dt>
                <dd>
                  <MoneyValue cents={difference.data.after.adjustedDueCents} />
                </dd>
              </div>
              <div>
                <dt>Saldo restante</dt>
                <dd>
                  <MoneyValue cents={difference.data.after.remainingCents} />
                </dd>
              </div>
              <div>
                <dt>Custo evitável</dt>
                <dd>
                  <MoneyValue cents={difference.data.after.avoidableCents} />
                </dd>
              </div>
            </dl>
            <Link href={'/app/acerto/pagamentos/' + difference.data.after.paymentId}>
              Ver pagamento no acerto
            </Link>
            <FinancialEvidenceSection
              client={client}
              target={{ kind: 'JUSTIFICATION', id: eventId }}
              pathname={'/app/configuracoes/historico/' + eventId}
              query={evidenceQuery.toString()}
              page={financialEvidencePage(search.comprovantesPagina)}
            />
          </div>
        ) : (
          <p role="alert">Não foi possível ler a explicação registrada.</p>
        )
      ) : allocationRecorded ? (
        reconciled?.success ? (
          <div className="stack">
            {reconciled.data.accountType === 'CASH' && <h2>{auditLabel(data.action)}</h2>}
            <dl className="summary-grid">
              <div>
                <dt>Valor do movimento</dt>
                <dd>
                  <MoneyValue cents={reconciled.data.amountCents} />
                </dd>
              </div>
              {reconciled.data.postingDate &&
                reconciled.data.postingDate !== reconciled.data.paidOn && (
                  <>
                    <div>
                      <dt>Data do pagamento</dt>
                      <dd>{formatCivil(reconciled.data.paidOn)}</dd>
                    </div>
                    <div>
                      <dt>Data contábil da aplicação</dt>
                      <dd>{formatCivil(reconciled.data.postingDate)}</dd>
                    </div>
                  </>
                )}
              <div>
                <dt>Excedente sem alocação</dt>
                <dd>
                  <MoneyValue cents={reconciled.data.pendingCents} />
                </dd>
              </div>
            </dl>
            <ul className="purchase-list">
              {reconciled.data.allocations.map((allocation) => (
                <li key={allocation.obligationId}>
                  <p>{allocation.description}</p>
                  <MoneyValue cents={allocation.cents} />
                  {allocation.report && (
                    <p>Informe conciliado · versão {allocation.report.version}</p>
                  )}
                </li>
              ))}
            </ul>
            {z.uuid().safeParse(data.entity_id).success && (
              <Link href={'/app/acerto/pagamentos/' + data.entity_id}>Ver pagamento no acerto</Link>
            )}
          </div>
        ) : (
          <p role="alert">Não foi possível ler a conciliação registrada.</p>
        )
      ) : data.action === 'reconciliation.evidence_approve' ? (
        evidence.success ? (
          <div className="stack">
            <dl className="summary-grid">
              <div>
                <dt>Evidência aprovada</dt>
                <dd>{evidenceLabels[evidence.data.kind]}</dd>
              </div>
              <div>
                <dt>Versão</dt>
                <dd>{evidence.data.version}</dd>
              </div>
            </dl>
            <Link href={'/app/compromissos/' + evidence.data.obligationId}>Ver obrigação</Link>
          </div>
        ) : (
          <p role="alert">Não foi possível ler a evidência aprovada.</p>
        )
      ) : data.action === 'recurrence.payment_report' ? (
        report.success && z.uuid().safeParse(data.entity_id).success ? (
          <div className="stack">
            <dl className="summary-grid">
              {previousReport.success && (
                <div>
                  <dt>Informação anterior · {formatCivil(previousReport.data.paidOn)}</dt>
                  <dd>
                    <MoneyValue cents={previousReport.data.cents} />
                  </dd>
                </div>
              )}
              <div>
                <dt>Pagamento informado em {formatCivil(report.data.paidOn)}</dt>
                <dd>
                  <MoneyValue cents={report.data.cents} />
                </dd>
              </div>
            </dl>
            <Link className="action-link" href={'/app/compromissos/calendario/' + data.entity_id}>
              Ver ocorrência
            </Link>
          </div>
        ) : (
          <p role="alert">Não foi possível ler o pagamento informado.</p>
        )
      ) : data.action === 'recurrence.revise' ? (
        revision.success && data.entity_id === revision.data.payload.id ? (
          <div className="stack">
            <RevisionPreview
              preview={revision.data}
              names={[
                people?.data?.[0]?.profiles.display_name ?? 'Integrante A',
                people?.data?.[1]?.profiles.display_name ?? 'Integrante B',
              ]}
            />
            <Link className="action-link" href={'/app/compromissos/recorrencias/' + data.entity_id}>
              Ver recorrência
            </Link>
          </div>
        ) : (
          <p role="alert">Não foi possível ler a revisão da recorrência.</p>
        )
      ) : data.action === 'recurrence.create' || data.action === 'recurrence.charge' ? (
        <div className="stack">
          {data.action === 'recurrence.create' && recurrence.success ? (
            <dl className="summary-grid">
              <div>
                <dt>Recorrência</dt>
                <dd>{recurrence.data.description}</dd>
              </div>
              <div>
                <dt>Primeira competência</dt>
                <dd>{formatPeriod(recurrence.data.firstPeriod.slice(0, 7))}</dd>
              </div>
              <div>
                <dt>
                  {recurrence.data.kind === 'VARIABLE'
                    ? 'Estimativa por ocorrência'
                    : 'Valor regular'}
                </dt>
                <dd>
                  <MoneyValue
                    cents={recurrence.data.regularCents ?? recurrence.data.estimatedCents}
                  />
                </dd>
              </div>
            </dl>
          ) : data.action === 'recurrence.charge' && charge.success ? (
            <dl className="summary-grid">
              <div>
                <dt>Competência da cobrança</dt>
                <dd>{formatPeriod(charge.data.period.slice(0, 7))}</dd>
              </div>
              {previousCharge.success && previousCharge.data.cents !== null && (
                <div>
                  <dt>Valor anterior</dt>
                  <dd>
                    <MoneyValue cents={previousCharge.data.cents} />
                  </dd>
                </div>
              )}
              <div>
                <dt>Valor registrado</dt>
                <dd>
                  <MoneyValue cents={charge.data.cents} />
                </dd>
              </div>
            </dl>
          ) : (
            <p role="alert">Não foi possível ler os dados desta alteração.</p>
          )}
          {z.uuid().safeParse(data.entity_id).success && (
            <Link className="action-link" href={`/app/compromissos/recorrencias/${data.entity_id}`}>
              Ver recorrência
            </Link>
          )}
        </div>
      ) : data.action === 'commitment.create' ? (
        purchase.success ? (
          <PurchaseSummary
            approval={purchase.data}
            names={
              purchase.data.members.map(
                (id) =>
                  people?.data?.find((item) => item.id === id)?.profiles.display_name ??
                  'Integrante não disponível',
              ) as [string, string]
            }
          />
        ) : (
          <p role="alert">Não foi possível ler os valores desta compra.</p>
        )
      ) : data.action === 'account.create' ? (
        account.success ? (
          <dl>
            <dt>Conta criada</dt>
            <dd>{account.data.name}</dd>
            <dt>Tipo</dt>
            <dd>{accountTypeLabels[account.data.type]}</dd>
            <dt>Titularidade</dt>
            <dd>
              {account.data.ownership === 'JOINT'
                ? 'Conjunta'
                : (people?.data?.find((m) => m.id === account.data.ownerId)?.profiles
                    .display_name ?? 'Não disponível')}
            </dd>
          </dl>
        ) : (
          <p role="alert">Não foi possível ler a conta desta alteração.</p>
        )
      ) : data.action === 'category.create' || data.action === 'category.archive' ? (
        category.success ? (
          <dl>
            <dt>Categoria</dt>
            <dd>{category.data.name}</dd>
            {category.data.kind && (
              <>
                <dt>Grupo</dt>
                <dd>{categoryKindLabels[category.data.kind]}</dd>
              </>
            )}
            <dt>Estado após a alteração</dt>
            <dd>{category.data.archived ? 'Arquivada' : 'Ativa'}</dd>
          </dl>
        ) : (
          <p role="alert">Não foi possível ler a categoria desta alteração.</p>
        )
      ) : data.action === 'transaction.manual' ? (
        manual.success && catalog ? (
          <ManualSummary entry={manual.data} catalog={catalog} />
        ) : (
          <p role="alert">Não foi possível ler o movimento desta alteração.</p>
        )
      ) : data.action.startsWith('opening.') ? (
        opening.success ? (
          <>
            <OpeningSummary
              value={opening.data}
              status={opening.data.status}
              names={
                opening.data.members.map(
                  (id) =>
                    people?.data?.find((m) => m.id === id)?.profiles.display_name ??
                    'Integrante não disponível',
                ) as [string, string]
              }
            />
            <p>
              Proposto por{' '}
              {people?.data?.find((m) => m.id === opening.data.proposedBy)?.profiles.display_name ??
                'Integrante não disponível'}
              .
              {opening.data.acceptedBy &&
                ` Aceito por ${people?.data?.find((m) => m.id === opening.data.acceptedBy)?.profiles.display_name ?? 'Integrante não disponível'}.`}
            </p>
            {opening.data.status === 'REVERSED' && (
              <p>
                Reversão registrada em {formatCivil(opening.data.postingDate)}. O acordo original
                permanece no histórico.
              </p>
            )}
          </>
        ) : (
          <p role="alert">Não foi possível ler o saldo inicial desta alteração.</p>
        )
      ) : data.action === 'card_bill_payment.record' ||
        data.action === 'card_bill_payment.review_pending' ? (
        <Link className="action-link" href={`/app/acerto/pagamentos/${data.entity_id}`}>
          Ver pagamento da fatura
        </Link>
      ) : data.action.startsWith('card_bill_adjustment.') && adjustmentBill.success ? (
        <Link
          className="action-link"
          href={`/app/contas/faturas/${adjustmentBill.data}#ajuste-${data.entity_id}`}
        >
          Ver ajuste da fatura
        </Link>
      ) : data.action === 'payment.record' ? (
        payment && paymentState.success ? (
          <PaymentSummary
            value={payment}
            status={paymentState.data.status}
            names={
              payment.members.map(
                (id) =>
                  people?.data?.find((m) => m.id === id)?.profiles.display_name ??
                  'Integrante não disponível',
              ) as [string, string]
            }
          />
        ) : (
          <p role="alert">Não foi possível ler o pagamento desta alteração.</p>
        )
      ) : data.action === 'payment.reverse' ? (
        reversal.success ? (
          <div>
            <p>
              Reversão em {formatCivil(reversal.data.date)}. Movimento e registros originais
              preservados.
            </p>
            <dl className="purchase-totals summary-grid">
              <div>
                <dt>Valor original</dt>
                <dd>
                  <MoneyValue cents={reversal.data.amount} />
                </dd>
              </div>
              {reversal.data.members.map((id, index) => (
                <div key={id}>
                  <dt>
                    Variação no crédito confirmado de{' '}
                    {people?.data?.find((m) => m.id === id)?.profiles.display_name ??
                      'Integrante não disponível'}
                  </dt>
                  <dd>
                    <MoneyValue cents={reversal.data.credits[index]} />
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ) : (
          <p role="alert">Não foi possível ler a reversão desta alteração.</p>
        )
      ) : (
        <p>Alteração registrada no histórico da família.</p>
      )}
      <Link
        className="action-link icon-action"
        href={historyReturn}
        aria-label="Voltar ao histórico"
        title="Voltar ao histórico"
      >
        <Icon name="arrow-left" />
      </Link>
    </section>
  );
}
