'use client';
import { useContext, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { z } from 'zod';
import {
  STATEMENT_FILE_LIMIT,
  statementOptionsSchema,
  type FileImportPreview,
} from '@/domain/statement-import';
import type { ImportBatchRecord } from '@/domain/imports';
import type { ManualCatalog } from '@/server/manual-catalog';
import { visibilityHref } from '@/domain/navigation';
import { HiddenValues } from '@/components/privacy';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { PrivateLink as Link } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { ImportPreview } from './import-preview';
import { ImportOptions } from './import-options';
import { previewFileImport, confirmFileImport } from './actions';

type Account = Pick<ManualCatalog['accounts'][number], 'id' | 'name' | 'type' | 'version'>;
class ImportInputError extends Error {}
export function ImportEditor({
  accounts,
  resume,
}: {
  accounts: Account[];
  resume: ImportBatchRecord | null;
}) {
  const router = useRouter();
  const hidden = useContext(HiddenValues);
  const form = useRef<HTMLFormElement>(null);
  const fileField = useRef<HTMLInputElement>(null);
  const reasonField = useRef<HTMLInputElement>(null);
  const sending = useRef(false);
  const keys = useRef(new Map<number, string>());
  const [file, setFile] = useState<File | null>(null);
  const [format, setFormat] = useState<'CSV' | 'OFX'>(resume?.format ?? 'CSV');
  const [preview, setPreview] = useState<FileImportPreview | null>(null);
  const [progress, setProgress] = useState<NonNullable<FileImportPreview['batch']> | null>(null);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [started, setStarted] = useState(false);
  const [reason, setReason] = useState('');
  const [reviewReason, setReviewReason] = useState('');
  const [error, setError] = useState('');
  const resumeOptions = resume ? statementOptionsSchema.parse(resume.options) : null;
  function resetPreview() {
    setPreview(null);
    setProgress(null);
    setPage(1);
    setError('');
    keys.current.clear();
  }
  function request(manifest?: FileImportPreview['manifest']) {
    if (!file) {
      fileField.current?.focus();
      throw new ImportInputError('Selecione um arquivo sintético.');
    }
    if (file.size > STATEMENT_FILE_LIMIT)
      throw new ImportInputError('O arquivo supera 2 MiB. Divida o extrato em arquivos menores.');
    if (!form.current) throw new ImportInputError('Confira a configuração do extrato.');
    const fields = new FormData(form.current);
    const account = accounts.find(
      (account) =>
        account.id === (manifest?.accountId ?? resume?.account_id ?? fields.get('accountId')),
    );
    if (!account) throw new ImportInputError('Selecione a conta do extrato.');
    const options =
      manifest?.options ??
      resumeOptions ??
      statementOptionsSchema.parse(
        format === 'OFX'
          ? { format, encoding: fields.get('encoding') }
          : {
              format,
              encoding: fields.get('encoding'),
              delimiter: fields.get('delimiter'),
              hasHeader: fields.get('hasHeader') === 'on',
              dateFormat: fields.get('dateFormat'),
              numberFormat: fields.get('numberFormat'),
              currency: fields.get('currency'),
              columns: {
                date: Number(fields.get('dateColumn')) - 1,
                description: Number(fields.get('descriptionColumn')) - 1,
                amount: Number(fields.get('amountColumn')) - 1,
              },
              direction:
                fields.get('directionMode') === 'COLUMN'
                  ? {
                      mode: 'COLUMN',
                      column: Number(fields.get('directionColumn')) - 1,
                      inValue: fields.get('inValue'),
                      outValue: fields.get('outValue'),
                    }
                  : { mode: 'SIGNED' },
            },
      );
    const payload = new FormData();
    payload.set('file', file);
    payload.set('accountId', account.id);
    payload.set('accountVersion', String(manifest?.accountVersion ?? account.version));
    payload.set('options', JSON.stringify(options));
    return payload;
  }
  async function inspect() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await previewFileImport(
        request(started && preview ? preview.manifest : undefined),
      );
      if (!result.ok) {
        setError(result.message);
        return;
      }
      if (
        resume &&
        (result.data.manifest.fileHash !== resume.file_hash ||
          result.data.manifest.mappingHash !== resume.mapping_hash)
      ) {
        setError(
          'Escolha o mesmo arquivo e a mesma configuração da importação que deseja continuar.',
        );
        return;
      }
      setPreview(result.data);
      setProgress(result.data.batch);
      setPage(1);
      keys.current.clear();
    } catch (error) {
      setError(
        error instanceof z.ZodError
          ? 'Revise os campos de mapeamento do arquivo.'
          : error instanceof ImportInputError
            ? error.message
            : 'Não foi possível conferir o arquivo. Seus campos foram preservados.',
      );
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  async function apply() {
    if (sending.current || !preview)
      return { ok: false as const, message: 'Confira a prévia antes de confirmar.' };
    sending.current = true;
    setBusy(true);
    setStarted(true);
    setError('');
    let cursor = progress?.nextOrdinal ?? 1;
    let version = progress?.version ?? 0;
    try {
      while (cursor <= preview.manifest.totalRows) {
        const approved = preview.approvals.find((approval) => approval.startOrdinal === cursor);
        if (!approved)
          throw new Error(
            'A prévia não corresponde ao próximo bloco. Confira o resumo antes de continuar.',
          );
        const key = keys.current.get(cursor) ?? crypto.randomUUID();
        keys.current.set(cursor, key);
        const payload = request(preview.manifest);
        payload.set('startOrdinal', String(cursor));
        payload.set('approved', JSON.stringify(approved));
        payload.set('key', key);
        payload.set('version', String(version));
        payload.set('reason', reviewReason);
        const result = await confirmFileImport(payload);
        if (!result.ok) {
          setError(result.message);
          return { ok: false as const, message: result.message };
        }
        keys.current.delete(cursor);
        if (result.data.state !== 'APPLYING') {
          router.push(visibilityHref(`/app/importacoes/${result.data.batchId}`, hidden));
          return { ok: true as const };
        }
        setProgress({
          id: result.data.batchId,
          state: result.data.state,
          nextOrdinal: result.data.nextOrdinal,
          version: result.version,
        });
        if (result.data.nextOrdinal <= cursor)
          throw new Error('O ponto salvo não avançou. Confira o resumo antes de continuar.');
        cursor = result.data.nextOrdinal;
        version = result.version;
      }
      return { ok: false as const, message: 'Confira a situação no histórico das importações.' };
    } catch {
      const message =
        'Resultado não confirmado. O arquivo e o ponto salvo foram preservados; confira o resumo ou repita a confirmação para continuar.';
      setError(message);
      return { ok: false as const, message };
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  if (hidden)
    return (
      <p role="status">
        Mostre os valores para selecionar e revisar o extrato. O arquivo e os campos permanecem
        somente na memória desta página.
      </p>
    );
  return (
    <div>
      <p>
        Use exclusivamente arquivos sintéticos nesta etapa. Limite: 2 MiB e 10.000 registros;
        gravação em blocos de até 200.
      </p>
      <p>
        O arquivo permanece na memória desta página. Depois de recarregar, selecione novamente o
        mesmo arquivo para continuar do ponto salvo.
      </p>
      {resume && (
        <p>
          Continuando importação: {resume.next_ordinal - 1} de {resume.total_rows} registros já
          processados. A conta e a configuração foram preservadas.
        </p>
      )}
      <form
        className="form-panel"
        ref={form}
        aria-label="Preparar importação de extrato"
        method="post"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void inspect();
        }}
      >
        <div className="field">
          <label htmlFor="statement-account">Conta do extrato</label>
          <select
            id="statement-account"
            name="accountId"
            defaultValue={resume?.account_id ?? ''}
            disabled={busy || started || !!resume}
            onChange={resetPreview}
          >
            <option value="">Selecione a conta</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name} · {account.type === 'CREDIT_CARD' ? 'Cartão' : 'Conta bancária'}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="statement-file">Arquivo sintético</label>
          <input
            ref={fileField}
            id="statement-file"
            type="file"
            accept=".csv,.ofx"
            disabled={busy || started}
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              resetPreview();
            }}
          />
        </div>
        <fieldset
          className="form-fields"
          disabled={busy || started || !!resume}
          onChange={resetPreview}
        >
          <ImportOptions format={format} options={resumeOptions} onFormat={setFormat} />
        </fieldset>
        <Button type="submit" disabled={busy || accounts.length === 0}>
          {busy ? 'Conferindo…' : started ? 'Revisar novamente' : 'Gerar prévia'}
        </Button>
      </form>
      {error && <p role="alert">{error}</p>}
      {progress && (
        <p role="status">
          Ponto salvo: {Math.min(progress.nextOrdinal - 1, preview?.manifest.totalRows ?? 0)} de{' '}
          {preview?.manifest.totalRows ?? 0} registros processados.
        </p>
      )}
      {preview && (
        <>
          <ImportPreview preview={preview} page={page} onPage={setPage} />
          {progress && progress.state !== 'APPLYING' ? (
            <p>
              Este arquivo já possui um lote{' '}
              {progress.state === 'UNDONE' ? 'desfeito' : 'concluído'}.{' '}
              <Link className="action-link" href={`/app/importacoes/${progress.id}`}>
                Ver resumo da importação
              </Link>
            </p>
          ) : (
            <>
              <div className="field">
                <label htmlFor="statement-reason">Motivo da importação</label>
                <input
                  ref={reasonField}
                  id="statement-reason"
                  maxLength={500}
                  value={reason}
                  disabled={busy || started}
                  onChange={(event) => setReason(event.target.value)}
                />
              </div>
              <FinancialConfirmation
                triggerLabel={started || resume ? 'Continuar importação' : 'Revisar importação'}
                title="Confirmar importação do extrato"
                beforeOpen={async () => {
                  const parsed = z.string().trim().min(3).max(500).safeParse(reason);
                  if (!parsed.success) {
                    setError('Explique o motivo com pelo menos três caracteres.');
                    reasonField.current?.focus();
                    return false;
                  }
                  setReviewReason(parsed.data);
                  return true;
                }}
                onConfirm={apply}
              >
                <p>
                  Conta:{' '}
                  {accounts.find((account) => account.id === preview.manifest.accountId)?.name}.
                  Origem: {preview.manifest.format}. {preview.manifest.totalRows} registros, em
                  blocos de até 200.
                </p>
                <p>
                  A importação não confirma pagamentos nem altera o saldo informado da conta.
                  Coincidências serão preservadas para revisão; registros manuais não serão
                  apagados.
                </p>
                <p>Motivo: {reviewReason}.</p>
              </FinancialConfirmation>
            </>
          )}
        </>
      )}
      <Link className="action-link" href="/app/importacoes">
        Histórico de importações
      </Link>
    </div>
  );
}
