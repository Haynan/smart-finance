'use client';

import { useContext, useEffect, useRef, useState } from 'react';
import { CivilDateField, MoneyValue } from '@/components/financial-fields';
import { ContentPanel } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { HiddenValues, VisibilityField } from '@/components/privacy';
import { Button } from '@/components/ui/button';
import { formatCivil } from '@/domain/dates/civil';
import type { Candidates } from '@/domain/payment-match';
import {
  queueHref,
  reconciliationRoute,
  targetHref,
  type readHistory,
} from '../reconciliation-query';
import { targetLabels } from '../reconciliation-queue';
import { EvidenceEditor, evidenceLabels } from './evidence-editor';
import { AllocationEditor } from './allocation-editor';
import type { AllocationMembers } from './allocation-summary';

type Candidate = Candidates['rows'][number];
type Obligation = Candidates['obligation'];
type Account = { id: string; name: string };
type SearchRows = {
  rows: Candidate[];
  pagination: {
    page: number;
    total: number;
    pageSize: number;
    previousHref: string | null;
    nextHref: string | null;
  };
};
type SearchValues = ReturnType<typeof readHistory>['values'];
type AllocationContext = { period: string; members: AllocationMembers } | null;
const emptySearch: SearchValues = { inicio: '', fim: '', conta: '', busca: '' };
const factors: Record<Candidate['factors'][number]['kind'], string> = {
  ...evidenceLabels,
  ALIAS: 'Alias de descrição aprovado',
  ACCOUNT: 'Conta de pagamento habitual',
  DATE_NEAR: 'Data até três dias do vencimento',
  DATE_WINDOW: 'Data na janela de sugestão',
  AMOUNT: 'Valor igual ao saldo esperado',
};

function Receipt({
  id,
  obligation,
  shell,
  queuePage,
}: {
  id: string;
  obligation: string;
  shell: string;
  queuePage: number;
}) {
  const heading = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => heading.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <ContentPanel title="Recibo da conciliação">
      <div className="stack">
        <p ref={heading} role="status" tabIndex={-1}>
          Conciliação registrada.
        </p>
        <div className="page-actions">
          <Button asChild>
            <PrivateLink href={`/app/acerto/pagamentos/${id}?${shell}`} prefetch={false}>
              Ver pagamento no acerto
            </PrivateLink>
          </Button>
          <Button asChild variant="outline">
            <PrivateLink href={`/app/compromissos/${obligation}?${shell}`} prefetch={false}>
              Ver obrigação
            </PrivateLink>
          </Button>
          <Button asChild variant="outline">
            <PrivateLink href={queueHref(shell, queuePage)} prefetch={false}>
              Voltar à conciliação
            </PrivateLink>
          </Button>
        </div>
      </div>
    </ContentPanel>
  );
}

function CandidateRows({
  rows,
  selected,
  choose,
  suggested,
}: {
  rows: Candidate[];
  selected: Candidate | null;
  choose: (row: Candidate) => void;
  suggested: boolean;
}) {
  const hidden = useContext(HiddenValues);
  return (
    <ol className="divide-y">
      {rows.map((candidate) => (
        <li key={candidate.id} className="stack py-4 first:pt-0 last:pb-0">
          <label className="flex min-h-11 min-w-0 cursor-pointer items-center gap-3 font-semibold">
            <input
              type="radio"
              name="selected-payment"
              className="size-5 shrink-0 accent-primary"
              value={candidate.id}
              checked={candidate.id === selected?.id}
              disabled={candidate.blockedReason !== null}
              aria-describedby={candidate.blockedReason ? `blocked-${candidate.id}` : undefined}
              onChange={() => choose(candidate)}
            />
            <span className="wrap-anywhere">{candidate.description}</span>
          </label>
          <p className="wrap-anywhere text-sm text-muted-foreground">
            {formatCivil(candidate.date)} · {candidate.accountName}
            {candidate.accountType === 'CASH' && ' · Espécie'}
          </p>
          <MoneyValue cents={candidate.cents} />
          {candidate.blockedReason && (
            <p id={`blocked-${candidate.id}`}>Movimento bancário pendente</p>
          )}
          {candidate.requiresCashConfirmation && <p>Pagamento em espécie a confirmar.</p>}
          {selected?.id === candidate.id && (
            <a href="#comparacao" className="action-link !inline-flex min-h-11 items-center">
              Ver comparação
            </a>
          )}
          {suggested && !hidden && !candidate.blockedReason && candidate.accountType !== 'CASH' && (
            <div className="stack">
              <div className="flex flex-wrap gap-x-3">
                <p className="font-semibold">
                  {candidate.score >= 80 ? 'Correspondência forte' : 'Conferir correspondência'}
                </p>
                <p>{candidate.score} pontos</p>
              </div>
              {candidate.tied && <p>Empate na pontuação</p>}
              <details className="disclosure">
                <summary>Fatores da correspondência</summary>
                <ul className="grid gap-1">
                  {candidate.factors.map(({ kind, points }) => (
                    <li key={kind}>
                      <span>{factors[kind]}</span> <span>+{points} pontos</span>
                    </li>
                  ))}
                </ul>
              </details>
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}

export function ReconciliationCandidates({
  obligation,
  suggestions,
  searchResults,
  shell,
  queuePage = 1,
  accounts = [],
  search = emptySearch,
  searchError,
  allocation,
}: {
  obligation: Obligation;
  suggestions: Candidate[];
  searchResults: SearchRows | null;
  shell: string;
  queuePage?: number;
  accounts?: Account[];
  search?: SearchValues;
  searchError?: string | null;
  allocation?: AllocationContext;
}) {
  const hidden = useContext(HiddenValues);
  const [selection, setSelection] = useState<Candidate | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const expanded = searchResults !== null || !!searchError;
  const rows = searchResults?.rows ?? (expanded ? [] : suggestions);
  const selected =
    (selection &&
      rows.find(
        (item) =>
          item.id === selection.id &&
          item.version === selection.version &&
          item.blockedReason === null,
      )) ||
    null;
  const difference = selected
    ? BigInt(selected.availableCents) - BigInt(obligation.openCents)
    : null;
  const evidenceCandidate = selected ?? selection;
  const pagination = searchResults?.pagination;
  const scopes = new URLSearchParams(shell);
  scopes.delete('ocultar');
  if (receipt)
    return <Receipt id={receipt} obligation={obligation.id} shell={shell} queuePage={queuePage} />;
  return (
    <>
      <div id="comparacao" tabIndex={-1} className="grid min-w-0 gap-4 lg:grid-cols-2">
        <ContentPanel title="Obrigação">
          <div className="stack">
            <h3 className="wrap-anywhere">{obligation.description}</h3>
            {obligation.targetKind && (
              <p>
                {obligation.targetKind === 'CASH_LOAN'
                  ? 'Parcela de empréstimo'
                  : 'Parcela de reembolso'}
              </p>
            )}
            <dl className="summary-grid">
              <div>
                <dt>Vencimento</dt>
                <dd>{formatCivil(obligation.dueDate)}</dd>
              </div>
              <div>
                <dt>Saldo a conciliar</dt>
                <dd>
                  <MoneyValue cents={obligation.openCents} />
                </dd>
              </div>
              {(obligation.status !== 'REPORTED' || !obligation.reported) && (
                <div>
                  <dt>Situação</dt>
                  <dd>{targetLabels[obligation.status]}</dd>
                </div>
              )}
            </dl>
            {obligation.reported && (
              <section className="stack border-t pt-3">
                <h3>Pagamento informado</h3>
                <p>Aguardando conciliação</p>
                <dl className="summary-grid">
                  <div>
                    <dt>Data informada</dt>
                    <dd>{formatCivil(obligation.reported.paidOn)}</dd>
                  </div>
                  <div>
                    <dt>Valor informado</dt>
                    <dd>
                      <MoneyValue cents={obligation.reported.cents} />
                    </dd>
                  </div>
                </dl>
              </section>
            )}
          </div>
        </ContentPanel>
        <ContentPanel title="Movimento">
          {selected ? (
            <div className="stack">
              <h3 className="wrap-anywhere">{selected.description}</h3>
              <dl className="summary-grid">
                <div>
                  <dt>Data</dt>
                  <dd>{formatCivil(selected.date)}</dd>
                </div>
                <div>
                  <dt>Conta</dt>
                  <dd className="wrap-anywhere">
                    {selected.accountName}
                    {selected.accountType === 'CASH' && ' · Espécie'}
                  </dd>
                </div>
                <div>
                  <dt>Valor do movimento</dt>
                  <dd>
                    <MoneyValue cents={selected.cents} />
                  </dd>
                </div>
                {selected.availableCents !== selected.cents && (
                  <div>
                    <dt>Valor disponível para conciliar</dt>
                    <dd>
                      <MoneyValue cents={selected.availableCents} />
                    </dd>
                  </div>
                )}
              </dl>
            </div>
          ) : (
            <p role="status">
              {selection
                ? 'O movimento mudou. Selecione novamente.'
                : 'Selecione um movimento para comparar.'}
            </p>
          )}
        </ContentPanel>
      </div>
      {difference !== null && !hidden && (
        <ContentPanel title={difference === 0n ? 'Diferença' : 'Diferença a explicar'}>
          {difference === 0n ? 'Sem diferença' : <MoneyValue cents={difference.toString()} />}
        </ContentPanel>
      )}
      <ContentPanel
        title={expanded ? 'Resultados da busca' : 'Sugestões de pagamento'}
        actions={
          expanded && (
            <Button asChild variant="outline">
              <PrivateLink href={targetHref(obligation.id, shell, queuePage)}>
                Voltar às sugestões
              </PrivateLink>
            </Button>
          )
        }
      >
        {searchError ? (
          <p role="alert">{searchError}</p>
        ) : !rows.length ? (
          <p role="status">
            {expanded
              ? 'Nenhum movimento encontrado com estes filtros.'
              : 'Nenhuma correspondência sugerida na janela inicial.'}
          </p>
        ) : (
          <CandidateRows
            rows={rows}
            selected={selected}
            choose={setSelection}
            suggested={!expanded}
          />
        )}
        {pagination && (pagination.previousHref || pagination.nextHref) && (
          <nav className="pagination" aria-label="Paginação · Resultados da busca">
            {pagination.previousHref ? (
              <Button asChild variant="outline">
                <PrivateLink href={pagination.previousHref}>Página anterior</PrivateLink>
              </Button>
            ) : (
              <Button disabled variant="outline">
                Página anterior
              </Button>
            )}
            <span>
              Página {pagination.page} de {Math.ceil(pagination.total / pagination.pageSize)}
            </span>
            {pagination.nextHref ? (
              <Button asChild variant="outline">
                <PrivateLink href={pagination.nextHref}>Próxima página</PrivateLink>
              </Button>
            ) : (
              <Button disabled variant="outline">
                Próxima página
              </Button>
            )}
          </nav>
        )}
      </ContentPanel>
      {selection && allocation && (
        <ContentPanel title="Alocar pagamento">
          <AllocationEditor
            key={selection.id}
            obligation={obligation}
            candidate={selected ?? selection}
            available={selected !== null}
            period={allocation.period}
            members={allocation.members}
            onRecorded={setReceipt}
          />
        </ContentPanel>
      )}
      {selected && allocation === null && (
        <p role="alert">
          Não foi possível consultar os integrantes. Atualize a página para conciliar.
        </p>
      )}
      {evidenceCandidate &&
        evidenceCandidate.accountType !== 'CASH' &&
        evidenceCandidate.evidenceKinds.length > 0 && (
          <ContentPanel title="Evidência da correspondência">
            <EvidenceEditor
              key={evidenceCandidate.id}
              obligation={obligation}
              candidate={evidenceCandidate}
              available={selected !== null}
            />
          </ContentPanel>
        )}
      <ContentPanel title="Buscar no histórico">
        <form
          className="form-fields max-w-xl"
          aria-label="Buscar no histórico"
          action={`${reconciliationRoute}/${obligation.id}`}
        >
          {Array.from(scopes).map(([name, value]) => (
            <input type="hidden" key={name} name={name} value={value} />
          ))}
          <VisibilityField />
          <input type="hidden" name="historico" value="1" />
          {queuePage > 1 && <input type="hidden" name="pagina" value={queuePage} />}
          <CivilDateField
            id="match-from"
            label="Data inicial"
            name="inicio"
            defaultValue={search.inicio}
          />
          <CivilDateField id="match-to" label="Data final" name="fim" defaultValue={search.fim} />
          <label htmlFor="match-account">
            Conta
            <select id="match-account" name="conta" defaultValue={search.conta}>
              <option value="">Todas as contas</option>
              {accounts.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label htmlFor="match-description">
            Descrição do movimento
            <input
              id="match-description"
              name="busca"
              maxLength={200}
              defaultValue={search.busca}
            />
          </label>
          <Button type="submit" className="min-h-12 justify-self-start">
            Buscar no histórico
          </Button>
        </form>
      </ContentPanel>
    </>
  );
}
