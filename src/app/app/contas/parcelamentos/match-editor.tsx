'use client';

import { useContext, useEffect, useRef, useState } from 'react';
import { DataTable } from '@/components/data-table';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { MoneyValue } from '@/components/financial-fields';
import { ContentPanel } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { HiddenValues } from '@/components/privacy';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';
import type {
  CardPurchaseMatchPayload,
  CardPurchaseMatchPreview,
  ReleaseCardPurchaseMatchPreview,
} from '@/domain/card-purchase-matches';
import type { ObligationApproval } from '@/domain/money/responsibility';
import { purchaseFields } from '@/domain/purchase-fields';
import { isConclusiveWriteFailure } from '@/domain/write-attempt';
import type { CommandResult } from '@/server/commands/result';
import { sourceLabels } from '../../lancamentos/review-labels';

export type CardPurchaseMatchCandidate = {
  id: string;
  version: number;
  description: string;
  date: string;
  cents: string | null;
  installmentNumber: number | null;
  needsReview: boolean;
  source?: keyof typeof sourceLabels;
};
type Request<Payload, Preview> = {
  payload: Payload;
  preview: Preview;
  version: number;
  key: string;
  reason: string;
};
type MatchRequest = Request<CardPurchaseMatchPayload, CardPurchaseMatchPreview>;
type ReleaseRequest = Request<string, ReleaseCardPurchaseMatchPreview>;
type Review =
  | {
      kind: 'match';
      request: MatchRequest;
      candidate: CardPurchaseMatchCandidate;
      names: [string, string];
    }
  | { kind: 'release'; request: ReleaseRequest };
type Result = CommandResult<{ id: string; occurrenceId: string }>;
export type CardPurchaseMatchEditorProps = {
  planId: string;
  occurrenceId: string;
  candidates: CardPurchaseMatchCandidate[];
  activeMatch: { id: string; transactionId: string } | null;
  names: [string, string];
  query: string;
  previewAction: (
    payload: CardPurchaseMatchPayload,
  ) => Promise<CommandResult<CardPurchaseMatchPreview>>;
  saveAction: (request: MatchRequest) => Promise<Result>;
  releasePreviewAction: (
    matchId: string,
  ) => Promise<CommandResult<ReleaseCardPurchaseMatchPreview>>;
  releaseAction: (request: ReleaseRequest) => Promise<Result>;
};

function CandidateEvidence({ row }: { row: CardPurchaseMatchCandidate }) {
  return (
    <p className="text-sm text-muted-foreground">
      {row.installmentNumber === null
        ? 'Número da parcela não confirmado'
        : `Parcela informada ${row.installmentNumber}`}{' '}
      · {row.needsReview ? 'Revisão pendente' : 'Sem revisão pendente'}
      {row.source && ` · ${sourceLabels[row.source]}`}
    </p>
  );
}

function Shares({ values, names }: { values: [string, string]; names: [string, string] }) {
  return (
    <ul className="grid gap-1 break-words">
      {values.map((value, index) => (
        <li key={index}>
          {names[index]} · <MoneyValue cents={value} />
        </li>
      ))}
    </ul>
  );
}

function MatchSummary({ review }: { review: Extract<Review, { kind: 'match' }> }) {
  const [expanded, setExpanded] = useState(false);
  const {
    candidate,
    names,
    request: { preview, reason },
  } = review;
  const compare = (title: string, approval: ObligationApproval) => (
    <section className="grid gap-1">
      <h3 className="font-semibold">{title}</h3>
      <p>
        Competência {formatPeriod(approval.period.slice(0, 7))} ·{' '}
        <MoneyValue cents={approval.total} />
      </p>
      <Shares values={approval.shares} names={names} />
    </section>
  );
  return (
    <div className="stack">
      <section>
        <h3 className="break-words">{candidate.description}</h3>
        <p>
          {formatCivil(candidate.date)} · <MoneyValue cents={candidate.cents} />
        </p>
        <CandidateEvidence row={candidate} />
      </section>
      <div className="grid gap-3 sm:grid-cols-2">
        {compare('Previsão do plano', preview.forecast.approval)}
        {preview.existing && compare('Obrigação existente', preview.existing.approval)}
      </div>
      {preview.difference.some((value) => value !== '0') && (
        <section className="grid gap-1">
          <h3 className="font-semibold">Diferença de responsabilidade</h3>
          <p>Obrigação existente menos a previsão do plano.</p>
          <Shares values={preview.difference} names={names} />
        </section>
      )}
      {preview.replacements.length > 0 && (
        <details className="disclosure" onToggle={(event) => setExpanded(event.currentTarget.open)}>
          <summary>
            Conferir {preview.replacements.length}{' '}
            {preview.replacements.length === 1 ? 'parcela recomposta' : 'parcelas recompostas'}
          </summary>
          {expanded && (
            <ol>
              {preview.replacements.map(({ occurrenceId, sequence, before, after }) => (
                <li key={occurrenceId} className="grid gap-1 border-t py-3">
                  <h3 className="font-semibold">Parcela {sequence}</h3>
                  <p>
                    {formatPeriod(after.period.slice(0, 7))} · <MoneyValue cents={after.total} />
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div>
                      <p className="font-semibold">Antes</p>
                      <Shares values={before.shares} names={names} />
                    </div>
                    <div>
                      <p className="font-semibold">Depois</p>
                      <Shares values={after.shares} names={names} />
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </details>
      )}
      <p>
        {preview.existing
          ? 'A obrigação existente será usada neste parcelamento. Sua classificação e seus lançamentos serão preservados.'
          : 'O lançamento será vinculado à obrigação da parcela prevista.'}{' '}
        Nenhum pagamento será registrado.
      </p>
      <p className="break-words">Motivo: {reason}</p>
    </div>
  );
}

export function CardPurchaseMatchEditor({
  planId,
  occurrenceId,
  candidates,
  activeMatch,
  names,
  query,
  previewAction,
  saveAction,
  releasePreviewAction,
  releaseAction,
}: CardPurchaseMatchEditorProps) {
  const hidden = useContext(HiddenValues);
  const [draft, setDraft] = useState<{
    candidate: CardPurchaseMatchCandidate;
    replan: boolean;
  } | null>(null);
  const selected =
    draft &&
    candidates.some(
      (row) =>
        row.id === draft.candidate.id &&
        row.version === draft.candidate.version &&
        row.cents !== null,
    )
      ? draft
      : null;
  if (draft && !selected) setDraft(null);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const [receipt, setReceipt] = useState<{
    kind: Review['kind'];
    version: number;
    correlationId: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState('');
  const sending = useRef(false);
  const receiptNode = useRef<HTMLParagraphElement>(null);
  const reasonNode = useRef<HTMLInputElement>(null);
  const chooser = useRef<HTMLParagraphElement>(null);
  const release = review ? review.kind === 'release' : activeMatch !== null;
  const reviewedCandidateCurrent =
    review?.kind !== 'match' ||
    uncertain ||
    (selected?.candidate.id === review.candidate.id &&
      selected?.candidate.version === review.candidate.version);

  useEffect(() => {
    if (!receipt || hidden) return;
    // Aguarda a devolução de foco do diálogo.
    const timer = setTimeout(() => receiptNode.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [receipt, hidden]);

  async function prepare() {
    if (sending.current || hidden || receipt) return false;
    if (uncertain) return review !== null;
    setReview(null);
    setError('');
    setReasonError('');
    if (!activeMatch && !selected) {
      setError('Selecione um lançamento desta página.');
      chooser.current?.focus();
      return false;
    }
    const validReason = purchaseFields.shape.reason.safeParse(reason);
    if (!validReason.success) {
      setReasonError(validReason.error.issues[0].message);
      reasonNode.current?.focus();
      return false;
    }
    sending.current = true;
    setBusy(true);
    try {
      if (activeMatch) {
        const result = await releasePreviewAction(activeMatch.id);
        if (!result.ok) {
          setError(result.message);
          return false;
        }
        setReview({
          kind: 'release',
          request: {
            payload: activeMatch.id,
            preview: result.data,
            version: result.data.occurrenceVersion,
            key: crypto.randomUUID(),
            reason: validReason.data,
          },
        });
      } else if (selected) {
        const payload: CardPurchaseMatchPayload = {
          occurrenceId,
          transactionId: selected.candidate.id,
          transactionVersion: selected.candidate.version,
          decision: selected.replan ? 'ADOPT_EXISTING_AND_REPLAN_OPEN' : 'CONFIRM_MATCH',
        };
        const result = await previewAction(payload);
        if (!result.ok) {
          setError(result.message);
          return false;
        }
        setReview({
          kind: 'match',
          candidate: selected.candidate,
          names,
          request: {
            payload,
            preview: result.data,
            version: result.data.occurrenceVersion,
            key: crypto.randomUUID(),
            reason: validReason.data,
          },
        });
      }
      return true;
    } catch {
      setError('Não foi possível gerar a prévia. Seus dados foram preservados.');
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  async function confirm() {
    if (!review || !reviewedCandidateCurrent || sending.current || hidden || receipt)
      return {
        ok: false as const,
        message: 'Feche a confirmação e revise a referência novamente.',
      };
    sending.current = true;
    setBusy(true);
    const pendingResult = {
      ok: false as const,
      message: 'Resultado não confirmado. Repita a mesma confirmação para consultar o resultado.',
    };
    try {
      const result = await (review.kind === 'match'
        ? saveAction(review.request)
        : releaseAction(review.request));
      if (result.ok)
        setReceipt({
          kind: review.kind,
          version: result.version,
          correlationId: result.correlationId,
        });
      else if (result.code === 'PROVIDER_UNAVAILABLE') {
        setUncertain(true);
        return pendingResult;
      } else if (!uncertain || isConclusiveWriteFailure(result.code)) {
        setUncertain(false);
        setReview(null);
      }
      return result;
    } catch {
      setUncertain(true);
      return pendingResult;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  if (hidden)
    return (
      <p role="status">
        Mostre os valores para conferir esta referência. Seus dados foram preservados.
      </p>
    );
  if (receipt) {
    return (
      <ContentPanel title="Resultado da conferência">
        <p ref={receiptNode} tabIndex={-1} role="status">
          {receipt.kind === 'match' ? 'Vínculo registrado.' : 'Referência liberada.'}
        </p>
        <p>
          Versão {receipt.version} · Recibo {receipt.correlationId}
        </p>
        <PrivateLink className="action-link" href={`/app/contas/parcelamentos/${planId}?${query}`}>
          Voltar ao parcelamento
        </PrivateLink>
      </ContentPanel>
    );
  }

  const choose = (row: CardPurchaseMatchCandidate) => {
    const pressed = row.id === selected?.candidate.id;
    return (
      <Button
        type="button"
        variant={pressed ? 'secondary' : 'outline'}
        aria-label={`Selecionar ${row.description}`}
        aria-pressed={pressed}
        disabled={row.cents === null || busy || uncertain}
        onClick={() => {
          setDraft({ candidate: row, replan: false });
          setReview(null);
          setError('');
        }}
      >
        {pressed && <Icon name="check" />}
        Selecionar
      </Button>
    );
  };
  const amount = (row: CardPurchaseMatchCandidate) =>
    row.cents === null ? 'Conversão em reais ausente' : <MoneyValue cents={row.cents} />;
  const movement = (row: CardPurchaseMatchCandidate) => (
    <PrivateLink
      className="action-link break-words"
      href={`/app/lancamentos/${row.id}?${query}`}
      prefetch={false}
    >
      {row.description}
    </PrivateLink>
  );
  return (
    <ContentPanel title={activeMatch ? 'Referência vinculada' : 'Lançamentos candidatos'}>
      {activeMatch ? (
        <PrivateLink
          className="action-link"
          href={`/app/lancamentos/${activeMatch.transactionId}?${query}`}
        >
          Ver lançamento vinculado
        </PrivateLink>
      ) : (
        <>
          <p ref={chooser} tabIndex={-1}>
            Escolha o lançamento que corresponde à parcela.
          </p>
          <DataTable
            rows={candidates}
            caption="Lançamentos candidatos"
            columns={[
              {
                id: 'description',
                header: 'Lançamento',
                cell: ({ row }) => (
                  <div className="break-words">
                    {movement(row.original)}
                    <CandidateEvidence row={row.original} />
                  </div>
                ),
              },
              { id: 'date', header: 'Data', cell: ({ row }) => formatCivil(row.original.date) },
              { id: 'amount', header: 'Valor', cell: ({ row }) => amount(row.original) },
              { id: 'choose', header: 'Escolha', cell: ({ row }) => choose(row.original) },
            ]}
            card={(row) => (
              <div className="grid gap-2">
                <div>{movement(row)}</div>
                <p>
                  {formatCivil(row.date)} · {amount(row)}
                </p>
                <CandidateEvidence row={row} />
                <div>{choose(row)}</div>
              </div>
            )}
          />
        </>
      )}
      <form
        className="form-panel stack"
        method="post"
        noValidate
        onSubmit={(event) => event.preventDefault()}
      >
        {error && <p role="alert">{error}</p>}
        {uncertain && (
          <p role="status">Repita a confirmação para recuperar o resultado deste envio.</p>
        )}
        <fieldset className="form-fields" disabled={busy || uncertain}>
          {!activeMatch && selected && (
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                checked={selected.replan}
                onChange={(event) => {
                  setDraft({ ...selected, replan: event.currentTarget.checked });
                  setReview(null);
                  setError('');
                }}
              />
              Aceito recompor parcelas futuras livres se houver diferença no rateio.
            </label>
          )}
          <div className="field">
            <label htmlFor="card-purchase-match-reason">Motivo do registro</label>
            <input
              id="card-purchase-match-reason"
              ref={reasonNode}
              value={reason}
              required
              maxLength={500}
              aria-invalid={!!reasonError}
              aria-describedby={reasonError ? 'card-purchase-match-reason-error' : undefined}
              onChange={(event) => {
                setReason(event.currentTarget.value);
                setReasonError('');
                setReview(null);
              }}
            />
            {reasonError && (
              <p id="card-purchase-match-reason-error" role="alert">
                {reasonError}
              </p>
            )}
          </div>
        </fieldset>
        <FinancialConfirmation
          triggerLabel={release ? 'Revisar liberação' : 'Revisar vínculo'}
          title={release ? 'Remover referência' : 'Confirmar vínculo da parcela'}
          beforeOpen={prepare}
          onConfirm={confirm}
        >
          {review?.kind === 'match' && reviewedCandidateCurrent && <MatchSummary review={review} />}
          {review?.kind === 'release' && (
            <>
              <p>
                Somente a referência será liberada. A compra, a classificação, a obrigação efetiva e
                a aposentadoria da previsão serão preservadas.
              </p>
              <p className="break-words">Motivo: {review.request.reason}</p>
            </>
          )}
          {review && !reviewedCandidateCurrent && (
            <p role="status">O lançamento saiu desta página. Feche e selecione novamente.</p>
          )}
        </FinancialConfirmation>
        {busy && <p role="status">Conferindo a referência…</p>}
      </form>
    </ContentPanel>
  );
}
