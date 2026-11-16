'use client';
import { useContext } from 'react';
import {
  reviewPreviewSchema,
  reviewApprovalSchema,
  type ReviewTransaction,
} from '@/domain/transaction-review';
import { z } from 'zod';
import { PrivateLink as Link } from '@/components/private-link';
import { PurchaseSummary } from '@/components/purchase-summary';
import type { ManualCatalog } from '@/server/manual-catalog';
import { HiddenValues } from '@/components/privacy';
import { MoneyValue } from '@/components/financial-fields';
import { ContentPanel } from '@/components/page-layout';
import { economicLabels } from '@/components/manual-summary';
import { formatBRL } from '@/domain/money/format';
import { formatCivil } from '@/domain/dates/civil';
import { sourceLabels, reviewLabels, responsibilityNames } from './review-labels';
export function ReviewHeadline({
  row,
  catalog,
}: {
  row: ReviewTransaction;
  catalog: ManualCatalog;
}) {
  return (
    <ContentPanel title={row.description} className="transaction-headline">
      <p className="financial-value">
        <MoneyValue cents={row.cents} />
      </p>
      <p>
        {formatCivil(row.date)} · {row.accountName} · {sourceLabels[row.source]}
      </p>
      <ul className="status-list" aria-label="Situações independentes do movimento">
        <li className="status">Banco: {row.status === 'POSTED' ? 'Processado' : 'Pendente'}</li>
        <li className="status">Revisão: {reviewLabels[row.reviewState]}</li>
        <li className="status">{economicLabels[row.economicType]}</li>
      </ul>
      <dl className="summary-grid">
        <div>
          <dt>Categoria</dt>
          <dd>
            {catalog.categories.find((category) => category.id === row.categoryId)?.name ??
              'Sem categoria / revisar'}
          </dd>
        </div>
        <div>
          <dt>Responsável operacional</dt>
          <dd>
            {catalog.members.find((member) => member.id === row.operatorId)?.name ??
              'Não informado'}
          </dd>
        </div>
      </dl>
      <p>Responsabilidade financeira: {responsibilityNames[row.responsibility]}.</p>
      <details className="disclosure">
        <summary>Como funciona</summary>
        <p>Classificação e processamento bancário não confirmam pagamento.</p>
      </details>
      {row.needsReview && (
        <p className="status" data-tone="warning" role="status">
          Há pendências na origem ou na identidade. Confira os originais e as coincidências antes de
          decidir.
        </p>
      )}
      {row.cents === null && (
        <p className="status" data-tone="warning" role="status">
          Conversão em BRL pendente. Valor não disponível para classificação financeira.
        </p>
      )}
      {row.importUndoneAt && (
        <p className="status" data-tone="warning" role="status">
          Importação desfeita. Esta origem permanece no histórico, sem novas classificações.
        </p>
      )}
    </ContentPanel>
  );
}
export function ReviewOriginal({
  row,
  heading = row.description,
  catalog,
}: {
  row: ReviewTransaction;
  heading?: string;
  catalog?: ManualCatalog;
}) {
  const hidden = useContext(HiddenValues);
  return (
    <section className="purchase-summary section-group stack">
      <h3>{heading}</h3>
      <h4>Original preservado</h4>
      <dl>
        <dt>Origem</dt>
        <dd>{sourceLabels[row.source]}</dd>
        <dt>Conta</dt>
        <dd>{row.accountName}</dd>
        <dt>Data de caixa</dt>
        <dd>{formatCivil(row.date)}</dd>
        <dt>Data recebida na origem</dt>
        <dd>{row.sourceDateRaw}</dd>
        <dt>Semântica da data</dt>
        <dd>
          {row.dateSemantic === 'CIVIL'
            ? 'Data civil sem horário'
            : 'Instante convertido para Fortaleza'}
        </dd>
        {row.sourceInstant && (
          <>
            <dt>Instante original</dt>
            <dd>{row.sourceInstant}</dd>
          </>
        )}
        <dt>Valor em BRL</dt>
        <dd>
          <MoneyValue cents={row.cents} />
        </dd>
        <dt>Valor original</dt>
        <dd>
          {hidden
            ? 'Valor oculto'
            : row.originalCents !== null && row.originalCurrency
              ? `${row.originalCurrency} ${formatBRL(row.originalCents).replace(/R\$\s*/, '')}`
              : 'Origem manual em BRL'}
        </dd>
        <dt>Direção</dt>
        <dd>{row.direction === 'OUT' ? 'Saída' : 'Entrada'}</dd>
        <dt>Estado bancário</dt>
        <dd>{row.status === 'POSTED' ? 'Processado' : 'Pendente'}</dd>
        <dt>Revisão</dt>
        <dd>{reviewLabels[row.reviewState]}</dd>
        <dt>Tipo econômico</dt>
        <dd>{economicLabels[row.economicType]}</dd>
        <dt>Categoria</dt>
        <dd>
          {catalog?.categories.find((category) => category.id === row.categoryId)?.name ??
            'Sem categoria / revisar'}
        </dd>
        <dt>Responsável operacional</dt>
        <dd>
          {catalog?.members.find((member) => member.id === row.operatorId)?.name ?? 'Não informado'}
        </dd>
        <dt>Pagador relatado</dt>
        <dd>
          {catalog?.members.find((member) => member.id === row.payerId)?.name ?? 'Não informado'}
        </dd>
        <dt>Responsabilidade financeira</dt>
        <dd>{responsibilityNames[row.responsibility]}</dd>
      </dl>
      {row.needsReview && (
        <p role="status">
          A origem informou uma alteração financeira. A base aprovada permanece preservada e exige
          revisão; classificar não resolve essa divergência.
        </p>
      )}
      {row.cents === null && (
        <p role="status">Conversão em BRL pendente. O valor original não entra no consolidado.</p>
      )}
      {row.importUndoneAt && (
        <p role="status">
          Importação desfeita. Origem e vínculos históricos preservados; novas classificações
          indisponíveis.
        </p>
      )}
      <p>Estado bancário não confirma pagamento nem identifica quem financiou a despesa.</p>
    </section>
  );
}
export function ReviewAudit({
  changes,
  catalog,
  shell,
}: {
  changes: unknown;
  catalog: ManualCatalog | null;
  shell: string;
}) {
  const schema = z.object({
    before: reviewPreviewSchema.shape.records.element.shape.before,
    after: reviewPreviewSchema.shape.records.element.shape.after.extend({
      obligationId: z.uuid().nullable(),
      purchase: reviewApprovalSchema.nullable(),
    }),
  });
  const record = schema.safeParse(changes);
  if (!catalog || !record.success)
    return <p role="alert">Não foi possível ler a classificação registrada.</p>;
  const { before, after } = record.data;
  const category = (id: string | null) =>
    catalog.categories.find((item) => item.id === id)?.name ?? 'Sem categoria';
  const operator = (id: string | null) =>
    catalog.members.find((item) => item.id === id)?.name ?? 'Não informado';
  return (
    <section className="section-group stack" data-testid="classification-audit">
      <h3>Classificação do lançamento</h3>
      <p>
        Tipo anterior: {economicLabels[before.economicType]} · Tipo após:{' '}
        {economicLabels[after.economicType]}
      </p>
      <p>
        Revisão anterior: {reviewLabels[before.reviewState]} · Revisão após:{' '}
        {reviewLabels[after.reviewState]}
      </p>
      <p>Categoria anterior: {category(before.categoryId)}</p>
      <p>Categoria após: {category(after.categoryId)}</p>
      <p>Responsável operacional anterior: {operator(before.operatorId)}</p>
      <p>Responsável operacional após: {operator(after.operatorId)}</p>
      {after.purchase && (
        <>
          <PurchaseSummary
            approval={after.purchase}
            names={[catalog.members[0].name, catalog.members[1].name]}
          />
          <ul>
            {after.purchase.components.map((component, index) => (
              <li key={index}>
                Categoria de {component.description}:{' '}
                {category(component.categoryId ?? after.categoryId)}
              </li>
            ))}
          </ul>
        </>
      )}
      {after.obligationId && (
        <Link className="action-link" href={`/app/compromissos/${after.obligationId}?${shell}`}>
          Ver compra vinculada
        </Link>
      )}
      <p>
        Classificar não confirma pagamento. O original e os vínculos históricos permanecem
        preservados.
      </p>
    </section>
  );
}
