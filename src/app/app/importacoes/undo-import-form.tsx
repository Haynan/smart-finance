'use client';
import { useContext, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { z } from 'zod';
import type { fileImportUndoPreviewSchema } from '@/domain/statement-import';
import { HiddenValues } from '@/components/privacy';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { previewUndoFileImport, undoFileImport } from './actions';

export function UndoImportForm({
  batchId,
  state,
}: {
  batchId: string;
  state: 'APPLYING' | 'COMPLETE' | 'UNDONE';
}) {
  const router = useRouter();
  const hidden = useContext(HiddenValues);
  const field = useRef<HTMLInputElement>(null);
  const keys = useRef(new Map<string, string>());
  const [reason, setReason] = useState('');
  const [review, setReview] = useState<z.infer<typeof fileImportUndoPreviewSchema> | null>(null);
  const [error, setError] = useState('');
  if (state === 'UNDONE')
    return <p>Esta importação foi desfeita. O histórico de origem continua disponível.</p>;
  if (hidden) return <p>Mostre os valores para revisar o desfazimento da importação.</p>;
  return (
    <form
      className="form-panel"
      aria-label="Desfazer importação"
      method="post"
      onSubmit={(event) => event.preventDefault()}
    >
      <h3>Desfazer importação</h3>
      <p>
        Somente os registros criados por este lote e sem dependências podem ser inativados.
        Lançamentos anteriores e o histórico de origem permanecem guardados.
      </p>
      <div className="field">
        <label htmlFor="undo-import-reason">Motivo do desfazimento</label>
        <input
          ref={field}
          id="undo-import-reason"
          maxLength={500}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            setError('');
          }}
        />
      </div>
      {error && <p role="alert">{error}</p>}
      <FinancialConfirmation
        triggerLabel="Revisar desfazimento"
        title="Confirmar desfazimento da importação"
        beforeOpen={async () => {
          setError('');
          if (reason.trim().length < 3 || reason.trim().length > 500) {
            setError('Explique o motivo com pelo menos três caracteres.');
            field.current?.focus();
            return false;
          }
          try {
            const result = await previewUndoFileImport(batchId);
            if (!result.ok) {
              setError(result.message);
              return false;
            }
            if (result.data.blocked) {
              setError(result.data.blocked.reason);
              return false;
            }
            setReview(result.data);
            return true;
          } catch {
            setError('Não foi possível conferir o desfazimento. Nenhuma alteração foi confirmada.');
            return false;
          }
        }}
        onConfirm={async () => {
          if (!review) return { ok: false, message: 'Confira a prévia do desfazimento.' };
          const identity = JSON.stringify([review.approval, reason.trim()]);
          const key = keys.current.get(identity) ?? crypto.randomUUID();
          keys.current.set(identity, key);
          const result = await undoFileImport({
            batchId,
            approved: review.approval,
            version: review.approval.version,
            key,
            reason: reason.trim(),
          });
          if (!result.ok) return { ok: false, message: result.message };
          keys.current.delete(identity);
          router.refresh();
          return { ok: true };
        }}
      >
        <p>
          {review?.rows ?? 0}{' '}
          {review?.rows === 1
            ? 'registro criado pelo lote será inativado se continuar sem vínculos.'
            : 'registros criados pelo lote serão inativados se continuarem sem vínculos.'}{' '}
          O banco confere as dependências novamente antes de gravar.
        </p>
        <p>Motivo: {reason.trim()}.</p>
      </FinancialConfirmation>
    </form>
  );
}
