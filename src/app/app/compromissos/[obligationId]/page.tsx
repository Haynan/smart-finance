import { Icon } from '@/components/ui/icon';
import { MoneyValue } from '@/components/financial-fields';
import { ContentPanel, PageHeader } from '@/components/page-layout';
import {
  financialEvidencePage,
  FinancialEvidenceSection,
} from '@/components/financial-evidence/financial-evidence-section';
import { PrivateLink as Link } from '@/components/private-link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { privatePage } from '@/server/auth/access';
import { reviewApprovalSchema as approvalSchema } from '@/domain/transaction-review';
import { readManualCatalog } from '@/server/manual-catalog';
import { CollectionState } from '@/components/collection-state';
import { PurchaseSummary } from '@/components/purchase-summary';
import { shellQuery } from '@/domain/navigation';
import { purchaseFundingSchema } from '@/domain/purchase-funding';
import { parseResult } from '@/server/commands/result';
import { PurchaseFundingEditor } from './purchase-funding-editor';
import { previewPurchaseFunding, recordPurchaseFunding } from './purchase-funding-actions';

export default async function PurchaseDetail({
  params,
  searchParams,
}: {
  params: Promise<{ obligationId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const { obligationId } = await params;
  if (!z.uuid().safeParse(obligationId).success) notFound();
  const [record, catalog] = await Promise.all([
    client
      .from('obligations_history_read')
      .select(
        'snapshot,cancelled,commitment_id,commitment_kind,retired_by_occurrence_id,replacement_obligation_id,retired_by,retired_at,retirement_reason',
      )
      .eq('household_id', membership.household_id)
      .eq('id', obligationId)
      .maybeSingle(),
    readManualCatalog(client, membership.household_id),
  ]);
  if (!record.error && !record.data) notFound();
  const approved = approvalSchema.safeParse(record.data?.snapshot);
  const search = await searchParams;
  const page =
    typeof search.pagina === 'string' && /^[1-9]\d{0,4}$/.test(search.pagina) ? search.pagina : '1';
  const shell = shellQuery({
    ...search,
    periodo: approved.success ? approved.data.period.slice(0, 7) : search.periodo,
  });
  const names = approved.success
    ? (approved.data.members.map(
        (id) =>
          catalog?.members.find((person) => person.id === id)?.name ?? 'Integrante não disponível',
      ) as [string, string])
    : null;
  const retired = record.data?.retired_by_occurrence_id;
  const kind = record.data?.commitment_kind;
  const fundingResponse =
    approved.success &&
    record.data?.cancelled === false &&
    !retired &&
    (kind === 'ONE_OFF' || kind === 'RECURRENCE' || kind === 'CARD_PURCHASE')
      ? await client.rpc('read_purchase_funding', { p_obligation_id: obligationId })
      : null;
  const funding = fundingResponse
    ? parseResult(fundingResponse.error ? null : fundingResponse.data, purchaseFundingSchema)
    : null;
  const loan = kind === 'CASH_LOAN';
  const repayment = kind === 'THIRD_PARTY_CARD';
  const acquisition = kind === 'THIRD_PARTY_ACQUISITION';
  const thirdParty = repayment || acquisition;
  const financing = loan || repayment;
  const balance = financing
    ? await client
        .from(loan ? 'cash_loan_installments_read' : 'third_party_card_installments_read')
        .select('total_cents,adjusted_cents,paid_cents,open_cents')
        .eq('household_id', membership.household_id)
        .eq('obligation_id', obligationId)
        .maybeSingle()
    : null;
  const openCents = balance?.data?.open_cents ?? null;
  const adjustedCents = balance?.data?.adjusted_cents;
  const agreement = acquisition
    ? (
        await client
          .from('third_party_card_installments_read')
          .select('card_id')
          .eq('household_id', membership.household_id)
          .eq('obligation_id', obligationId)
          .eq('plan_kind', 'ACQUISITION')
          .maybeSingle()
      ).data?.card_id
    : record.data?.commitment_id;
  const back =
    loan && agreement
      ? {
          href: `/app/compromissos/terceiros/${agreement}?${shell}`,
          label: 'Voltar ao empréstimo',
        }
      : thirdParty
        ? {
            href: `/app/compromissos/terceiros/cartoes${agreement ? '/' + agreement : ''}?${shell}`,
            label: 'Voltar ao cartão de terceiro',
          }
        : { href: `/app/compromissos?${shell}&pagina=${page}`, label: 'Voltar às compras' };
  const card = approved.success && approved.data.contract;
  const [title, historyAction, historyLabel] = loan
    ? ['Parcela de empréstimo', 'cash_loan.create', 'Histórico de empréstimos']
    : thirdParty
      ? [
          repayment ? 'Parcela de reembolso' : 'Parcela da compra no cartão de terceiro',
          'third_party_card.create',
          'Histórico de cartões de terceiros',
        ]
      : [
          'Detalhe da compra',
          card ? 'card_purchase.create' : 'commitment.create',
          card ? 'Histórico de parcelamentos' : 'Histórico de compras',
        ];
  return (
    <section className="section-group stack">
      <PageHeader
        title={title}
        actions={
          <Link
            className="action-link icon-action"
            href={back.href}
            aria-label={back.label}
            title={back.label}
          >
            <Icon name="arrow-left" />
          </Link>
        }
      />
      {record.error ||
      !catalog ||
      !approved.success ||
      !names ||
      typeof record.data?.cancelled !== 'boolean' ? (
        <CollectionState state="error" />
      ) : (
        <>
          {balance?.data && (
            <dl className="summary-grid surface">
              {adjustedCents != null && adjustedCents !== balance.data.total_cents && (
                <div>
                  <dt>Devido após ajustes</dt>
                  <dd>
                    <MoneyValue cents={adjustedCents} />
                  </dd>
                </div>
              )}
              <div>
                <dt>Valor pago</dt>
                <dd>
                  <MoneyValue cents={balance.data.paid_cents} />
                </dd>
              </div>
              <div>
                <dt>Saldo em aberto</dt>
                <dd>
                  <MoneyValue cents={openCents} />
                </dd>
              </div>
            </dl>
          )}
          {record.data.cancelled && (
            <p role="status">
              Compra inativa: a classificação que a gerou foi desfeita. Não é contabilizada no
              consumo ativo; composição, rateio e histórico permanecem preservados.
            </p>
          )}
          {retired && (
            <div role="status" className="stack">
              <p>Esta previsão foi substituída por uma compra já registrada.</p>
              <p>
                {record.data.retirement_reason} ·{' '}
                {catalog.members.find((m) => m.id === record.data?.retired_by)?.name ??
                  'Integrante'}
                {record.data.retired_at
                  ? ` · ${new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Fortaleza' }).format(new Date(record.data.retired_at))}`
                  : ''}
              </p>
              {record.data.replacement_obligation_id && (
                <Link
                  className="action-link"
                  href={`/app/compromissos/${record.data.replacement_obligation_id}?${shell}`}
                >
                  Ver compra vinculada
                </Link>
              )}
            </div>
          )}
          <PurchaseSummary
            approval={approved.data}
            names={names}
            loan={financing}
            thirdPartyAcquisition={acquisition}
          />
          {funding?.ok && funding.data.id === obligationId && (
            <PurchaseFundingEditor
              source={funding.data}
              names={names}
              previewAction={previewPurchaseFunding}
              recordAction={recordPurchaseFunding}
            />
          )}
          {funding?.ok === false && funding.code !== 'FORBIDDEN' && (
            <ContentPanel title="Origem do pagamento">
              <CollectionState state="error" />
            </ContentPanel>
          )}
          {!financing && (
            <ul>
              {approved.data.components.map((component, index) => (
                <li key={index}>
                  Categoria de {component.description}:{' '}
                  {catalog.categories.find((category) => category.id === component.categoryId)
                    ?.name ?? 'Sem categoria / revisar'}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {record.data && (
        <FinancialEvidenceSection
          client={client}
          target={{ kind: 'OBLIGATION', id: obligationId }}
          pathname={'/app/compromissos/' + obligationId}
          query={`${shell}&pagina=${page}`}
          page={financialEvidencePage(search.comprovantesPagina)}
          allowUpload={record.data.cancelled === false && !retired}
        />
      )}
      {approved.success && approved.data.contract && record.data?.commitment_id && (
        <Link
          className="action-link"
          href={`/app/contas/parcelamentos/${record.data.commitment_id}?${shell}`}
        >
          Ver parcelamento
        </Link>
      )}
      <Link className="action-link" href={`/app/configuracoes?tipo=${historyAction}&${shell}`}>
        {historyLabel}
      </Link>
      {!loan && !thirdParty && approved.success && record.data?.cancelled === false && !retired && (
        <Link
          className="action-link icon-action"
          href={`/app/lancamentos/novo?${shell}&obrigacao=${obligationId}`}
          aria-label="Registrar movimento desta compra"
          title="Registrar movimento desta compra"
        >
          <Icon name="plus" />
        </Link>
      )}
      {!acquisition &&
        (!financing || (openCents && openCents !== '0')) &&
        approved.success &&
        !approved.data.contract &&
        record.data?.cancelled === false &&
        !retired && (
          <Link
            className="action-link !inline-flex min-h-11 items-center"
            href={`/app/conciliacao/${obligationId}?${shell}`}
          >
            Conferir pagamentos
          </Link>
        )}
    </section>
  );
}
