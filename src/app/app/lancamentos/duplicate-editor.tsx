'use client';
import { Icon } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { useContext, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm, useWatch, type FieldPath } from 'react-hook-form';
import {
  duplicatePairPayloadSchema,
  duplicateMergePayloadSchema,
  effectiveDuplicateTransaction,
  type DuplicateCandidate,
  type DuplicateMergeRecord,
  type DuplicatePairPayload,
  type DuplicateMergePayload,
  type DuplicateMergePreview,
  type DuplicateMergeReversalPreview,
} from '@/domain/transaction-duplicates';
import type { ManualCatalog } from '@/server/manual-catalog';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { HiddenValues } from '@/components/privacy';
import { useHydrated } from '@/components/use-hydrated';
import { visibilityHref } from '@/domain/navigation';
import { sourceLabels } from './review-labels';
import { DuplicateComparison, DuplicateMergeEffect } from './duplicate-summary';
import {
  previewDuplicateMerge,
  mergeDuplicates,
  markDuplicateDistinct,
  previewDuplicateMergeReversal,
  reverseDuplicateMerge,
  reloadDuplicate,
} from './duplicate-actions';

type Fields = { decision: string; canonicalId: string; reason: string; undoReason: string };
type Review =
  | { decision: 'DISTINCT'; payload: DuplicatePairPayload; reason: string }
  | {
      decision: 'MERGE';
      payload: DuplicateMergePayload;
      preview: DuplicateMergePreview;
      reason: string;
    };
export function DuplicateEditor({
  candidate: initialCandidate,
  merge: initialMerge,
  catalog,
  query,
}: {
  candidate: DuplicateCandidate;
  merge: DuplicateMergeRecord | null;
  catalog: ManualCatalog;
  query: string;
}) {
  const router = useRouter(),
    hidden = useContext(HiddenValues),
    sending = useRef(false),
    keys = useRef(new Map<string, string>());
  const hydrated = useHydrated();
  const [candidate, setCandidate] = useState(initialCandidate),
    [merge, setMerge] = useState(initialMerge),
    [previous, setPrevious] = useState<DuplicateCandidate | null>(null),
    [chosenName, setChosenName] = useState('');
  const [busy, setBusy] = useState(false),
    [saved, setSaved] = useState(false),
    [conflict, setConflict] = useState(false),
    [error, setError] = useState(''),
    [epoch, setEpoch] = useState(0);
  const [review, setReview] = useState<Review | null>(null),
    [reversal, setReversal] = useState<DuplicateMergeReversalPreview | null>(null),
    [blocked, setBlocked] = useState<DuplicateMergePreview | DuplicateMergeReversalPreview | null>(
      null,
    );
  const form = useForm<Fields>({
    defaultValues: { decision: '', canonicalId: '', reason: '', undoReason: '' },
  });
  const decision = useWatch({ control: form.control, name: 'decision' }),
    canonicalId = useWatch({ control: form.control, name: 'canonicalId' });
  const effective = [
    effectiveDuplicateTransaction(candidate.first),
    effectiveDuplicateTransaction(candidate.second),
  ];
  const retained = !!canonicalId && !effective.some((row) => row.id === canonicalId);
  const disabled = !hydrated || busy || saved || conflict;
  const fieldError = (name: FieldPath<Fields>) =>
    form.getFieldState(name, form.formState).error?.message;
  const register = (name: FieldPath<Fields>) => ({
    ...form.register(name),
    'aria-invalid': !!fieldError(name),
    'aria-describedby': fieldError(name) ? `duplicate-error-${name}` : undefined,
  });
  const inline = (name: FieldPath<Fields>) =>
    fieldError(name) && (
      <p role="alert" id={`duplicate-error-${name}`}>
        {fieldError(name)}
      </p>
    );
  function invalid(name: FieldPath<Fields>, message: string) {
    form.setError(name, { message });
    form.setFocus(name);
    return false;
  }
  function invalidate() {
    setReview(null);
    setReversal(null);
    setBlocked(null);
    setEpoch((value) => value + 1);
    keys.current.clear();
  }
  async function preview() {
    if (sending.current || disabled || hidden) return false;
    setError('');
    form.clearErrors();
    setBlocked(null);
    const values = form.getValues();
    if (!['MERGE', 'DISTINCT'].includes(values.decision))
      return invalid('decision', 'Escolha a decisão sobre os registros.');
    if (values.decision === 'MERGE' && !effective.some((row) => row.id === values.canonicalId))
      return invalid(
        'canonicalId',
        'Escolha a identidade ativa entre as duas bases efetivas atuais.',
      );
    if (values.reason.trim().length < 3)
      return invalid('reason', 'Informe o motivo com pelo menos três caracteres.');
    const pointer = (row: { id: string; version: number }) => ({
      id: row.id,
      version: row.version,
    });
    const raw = {
      candidateId: candidate.id,
      first: pointer(candidate.first.transaction),
      second: pointer(candidate.second.transaction),
      effectiveFirst: pointer(effective[0]),
      effectiveSecond: pointer(effective[1]),
    };
    const pair = duplicatePairPayloadSchema.safeParse(raw);
    if (!pair.success) {
      setError(
        'As duas origens já pertencem à mesma identidade ativa ou mudaram. Recarregue para conferir.',
      );
      setConflict(true);
      return false;
    }
    if (values.decision === 'DISTINCT') {
      setReview({ decision: 'DISTINCT', payload: pair.data, reason: values.reason.trim() });
      return true;
    }
    const payload = duplicateMergePayloadSchema.safeParse({
      ...pair.data,
      canonicalId: values.canonicalId,
    });
    if (!payload.success)
      return invalid('canonicalId', 'Escolha uma identidade ativa válida para preservar.');
    sending.current = true;
    setBusy(true);
    try {
      const result = await previewDuplicateMerge(payload.data);
      if (!result.ok) {
        setError(result.message);
        if (result.code === 'VERSION_CONFLICT') setConflict(true);
        return false;
      }
      if (result.data.blocked) {
        setBlocked(result.data);
        return false;
      }
      setReview({
        decision: 'MERGE',
        payload: payload.data,
        preview: result.data,
        reason: values.reason.trim(),
      });
      return true;
    } catch {
      setError('Não foi possível conferir a decisão. Seus campos foram preservados.');
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  async function confirm() {
    if (sending.current || !review || disabled || hidden)
      return { ok: false as const, message: 'Revise a decisão antes de confirmar.' };
    sending.current = true;
    setBusy(true);
    const identity = JSON.stringify(review),
      key = keys.current.get(identity) ?? crypto.randomUUID();
    keys.current.set(identity, key);
    try {
      const result =
        review.decision === 'MERGE'
          ? await mergeDuplicates({
              payload: review.payload,
              preview: review.preview,
              version: candidate.version,
              key,
              reason: review.reason,
            })
          : await markDuplicateDistinct({
              payload: review.payload,
              version: candidate.version,
              key,
              reason: review.reason,
            });
      if (!result.ok && result.code === 'VERSION_CONFLICT') setConflict(true);
      if (result.ok) {
        setSaved(true);
        router.push(
          visibilityHref(
            review.decision === 'MERGE'
              ? `/app/lancamentos/${review.payload.canonicalId}?${query}`
              : `/app/lancamentos/duplicados?${query}`,
            hidden,
          ),
        );
      }
      return result;
    } catch {
      return {
        ok: false as const,
        message:
          'Resultado não confirmado. Seus campos foram preservados; confira o histórico antes de repetir.',
      };
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  async function reload() {
    if (sending.current || hidden) return;
    sending.current = true;
    setBusy(true);
    setError('');
    invalidate();
    try {
      const result = await reloadDuplicate({
        candidateId: candidate.id,
        mergeId: merge?.id ?? null,
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setPrevious(candidate);
      setCandidate(result.data.candidate);
      setMerge(result.data.merge);
      setConflict(false);
    } catch {
      setError('Não foi possível recarregar. Sua decisão, destino e motivos foram preservados.');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  async function previewUndo() {
    if (sending.current || disabled || hidden || !merge || merge.state !== 'ACTIVE') return false;
    setError('');
    form.clearErrors();
    setBlocked(null);
    if (form.getValues('undoReason').trim().length < 3)
      return invalid('undoReason', 'Informe motivo com pelo menos três caracteres.');
    sending.current = true;
    setBusy(true);
    try {
      const result = await previewDuplicateMergeReversal({ id: merge.id, version: merge.version });
      if (!result.ok) {
        setError(result.message);
        if (result.code === 'VERSION_CONFLICT') setConflict(true);
        return false;
      }
      if (result.data.blocked) {
        setBlocked(result.data);
        return false;
      }
      setReversal(result.data);
      return true;
    } catch {
      setError('Não foi possível conferir as dependências atuais. Seus campos foram preservados.');
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  async function undo() {
    if (sending.current || disabled || !merge || !reversal || hidden)
      return { ok: false as const, message: 'Revise o desfazimento antes de confirmar.' };
    sending.current = true;
    setBusy(true);
    const reason = form.getValues('undoReason').trim(),
      identity = JSON.stringify({ reversal, reason }),
      key = keys.current.get(identity) ?? crypto.randomUUID();
    keys.current.set(identity, key);
    try {
      const result = await reverseDuplicateMerge({
        id: merge.id,
        preview: reversal,
        version: merge.version,
        key,
        reason,
      });
      if (!result.ok && result.code === 'VERSION_CONFLICT') setConflict(true);
      if (result.ok) {
        setSaved(true);
        router.push(visibilityHref(`/app/lancamentos/duplicados?${query}`, hidden));
      }
      return result;
    } catch {
      return {
        ok: false as const,
        message:
          'Resultado não confirmado. Confira a associação no histórico antes de tentar novamente.',
      };
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <div>
      <DuplicateComparison candidate={candidate} catalog={catalog} query={query} />
      {previous && (
        <p role="status">
          Dados atuais após recarregar: revisão anterior {previous.version} · revisão atual{' '}
          {candidate.version}. Sua decisão e os campos digitados foram preservados.
        </p>
      )}
      {hidden && (
        <p role="status">
          Mostre os valores para revisar a decisão. Seus campos permanecem preservados.
        </p>
      )}
      {conflict && !hidden && (
        <Button
          variant="outline"
          type="button"
          disabled={busy}
          onClick={reload}
          size="icon"
          aria-label="Recarregar dados mantendo decisão"
          title="Recarregar dados mantendo decisão"
        >
          <Icon name="refresh" />
        </Button>
      )}
      {error && !hidden && <p role="alert">{error}</p>}
      {blocked && !hidden && (
        <DuplicateMergeEffect preview={blocked} catalog={catalog} query={query} />
      )}
      {candidate.effectiveState !== 'MERGED' ? (
        <form
          className="form-panel"
          noValidate
          hidden={hidden}
          inert={hidden}
          onSubmit={(event) => event.preventDefault()}
        >
          <fieldset className="form-fields" disabled={disabled}>
            <h3>Decidir sobre os registros</h3>
            <label>
              Decisão sobre os registros
              <select
                {...register('decision')}
                onChange={(event) => {
                  form.setValue('decision', event.target.value);
                  invalidate();
                }}
              >
                <option value="">Escolha a decisão</option>
                <option value="DISTINCT">São operações diferentes</option>
                <option value="MERGE">São a mesma operação</option>
              </select>
            </label>
            {inline('decision')}
            {decision === 'MERGE' && (
              <fieldset className="form-fields">
                <legend>Identidade ativa após mesclar</legend>
                <p>
                  Escolha uma das bases efetivas. Uma origem histórica já associada não pode ser
                  escolhida como destino ativo.
                </p>
                {effective.map((row, index) => (
                  <label
                    key={row.id}
                    className="flex min-h-12 min-w-0 items-center gap-2 break-all"
                  >
                    <input
                      {...register('canonicalId')}
                      type="radio"
                      value={row.id}
                      checked={canonicalId === row.id}
                      aria-label={`Manter ativa a base ${index + 1}: ${row.description} · ${sourceLabels[row.source]}`}
                      onChange={() => {
                        form.setValue('canonicalId', row.id);
                        setChosenName(`${row.description} · ${row.accountName}`);
                        invalidate();
                      }}
                    />
                    Base {index + 1}: {row.description} · {row.accountName} ·{' '}
                    {sourceLabels[row.source]}
                  </label>
                ))}
                {inline('canonicalId')}
                {retained && (
                  <p role="status">
                    Escolha anterior preservada: {chosenName || 'destino da revisão anterior'}. Ela
                    não corresponde mais às bases efetivas atuais; escolha novamente de forma
                    explícita.
                  </p>
                )}
              </fieldset>
            )}
            <label>
              Motivo da decisão
              <input maxLength={500} {...register('reason')} />
            </label>
            {inline('reason')}
            <FinancialConfirmation
              key={`decision:${epoch}`}
              triggerLabel="Revisar decisão"
              title="Confirmar decisão sobre duplicidade"
              beforeOpen={preview}
              onConfirm={confirm}
            >
              {review &&
                (review.decision === 'MERGE' ? (
                  <DuplicateMergeEffect preview={review.preview} catalog={catalog} query={query} />
                ) : (
                  <>
                    <p>
                      Ambos os registros continuarão ativos. Esta decisão será lembrada nas próximas
                      importações; nenhuma origem ou vínculo será apagado.
                    </p>
                    <DuplicateComparison candidate={candidate} catalog={catalog} query={query} />
                  </>
                ))}
            </FinancialConfirmation>
          </fieldset>
        </form>
      ) : (
        <p role="status">
          As duas origens já representam a mesma identidade ativa. Nenhuma nova mesclagem é
          necessária.
        </p>
      )}
      {merge && (
        <details className="disclosure">
          <summary>Memória aprovada da mesclagem</summary>
          <p>
            {merge.state === 'ACTIVE'
              ? 'Associação ativa'
              : 'Mesclagem desfeita; histórico preservado'}{' '}
            · Motivo: {merge.reason}
          </p>
          {merge.reversalReason && <p>Motivo do desfazimento: {merge.reversalReason}</p>}
          <DuplicateMergeEffect preview={merge.approvedPreview} catalog={catalog} query={query} />
        </details>
      )}
      {merge?.state === 'ACTIVE' && (
        <form
          className="form-panel"
          noValidate
          hidden={hidden}
          inert={hidden}
          onSubmit={(event) => event.preventDefault()}
        >
          <fieldset className="form-fields" disabled={disabled}>
            <h3>Desfazer mesclagem</h3>
            <p>
              A prévia confere as dependências atuais. Desfazer não restaura snapshots antigos nem
              apaga alterações posteriores compatíveis.
            </p>
            <label>
              Motivo para desfazer a mesclagem
              <input maxLength={500} {...register('undoReason')} />
            </label>
            {inline('undoReason')}
            <FinancialConfirmation
              key={`reversal:${epoch}`}
              triggerLabel="Revisar desfazimento da mesclagem"
              title="Confirmar desfazimento da mesclagem"
              beforeOpen={previewUndo}
              onConfirm={undo}
            >
              {reversal && (
                <DuplicateMergeEffect preview={reversal} catalog={catalog} query={query} />
              )}
            </FinancialConfirmation>
          </fieldset>
        </form>
      )}
    </div>
  );
}
