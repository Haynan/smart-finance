'use server';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { requireAccess } from '@/server/auth/access';
import { createServiceClient } from '@/server/db/service';
import { commandLog, parseResult, type CommandResult } from '@/server/commands/result';
import { parseStatementFile, StatementParseError } from '@/server/imports/parser';
import {
  statementOptionsSchema,
  statementManifestBaseSchema,
  statementManifestSchema,
  fileImportBlockPreviewSchema,
  fileImportPreviewSchema,
  fileImportCommitSchema,
  fileImportUndoApprovalSchema,
  fileImportUndoPreviewSchema,
  fileImportUndoResultSchema,
  STATEMENT_FILE_LIMIT,
  STATEMENT_BATCH_SIZE,
  type FileImportPreview,
  type FileImportCommit,
} from '@/domain/statement-import';

const integer = (minimum: number) =>
  z
    .string()
    .regex(/^(0|[1-9]\d*)$/)
    .transform(Number)
    .pipe(z.number().int().min(minimum).max(2147483647));
const reason = z.string().trim().min(3).max(500);
const uploadFields = ['file', 'accountId', 'accountVersion', 'options'];
const commitFields = ['startOrdinal', 'approved', 'key', 'version', 'reason'];
function json(value: unknown, field: string) {
  try {
    const parsed: unknown = JSON.parse(
      z
        .string()
        .max(1024 * 1024)
        .parse(value),
    );
    return parsed;
  } catch {
    throw new StatementParseError(0, field, 'Configuração inválida; gere uma nova prévia.');
  }
}
function failure(error: unknown): Extract<CommandResult<never>, { ok: false }> {
  const parsed = z
    .enum([
      'AUTH_REQUIRED',
      'MFA_REQUIRED',
      'FORBIDDEN',
      'VERSION_CONFLICT',
      'IDEMPOTENCY_CONFLICT',
    ])
    .safeParse(error instanceof Error ? error.message : null);
  const code =
    error instanceof StatementParseError || error instanceof z.ZodError
      ? 'VALIDATION_ERROR'
      : parsed.success
        ? parsed.data
        : 'PROVIDER_UNAVAILABLE';
  return {
    ok: false,
    code,
    correlationId: crypto.randomUUID(),
    message:
      error instanceof StatementParseError
        ? error.message
        : code === 'VERSION_CONFLICT'
          ? 'O arquivo, o mapeamento ou a versão mudou. Gere uma nova prévia.'
          : code === 'VALIDATION_ERROR'
            ? 'Revise os campos do arquivo, a versão e o motivo.'
            : code === 'PROVIDER_UNAVAILABLE'
              ? 'Não foi possível concluir. Os dados existentes foram preservados.'
              : 'A conta ou a sessão não está autorizada para esta operação.',
  };
}
async function loadFile(form: FormData, committing = false) {
  if (!(form instanceof FormData)) throw new StatementParseError(0, 'arquivo');
  const allowed = new Set([...uploadFields, ...(committing ? commitFields : [])]);
  for (const key of form.keys())
    if (!allowed.has(key) || form.getAll(key).length !== 1)
      throw new StatementParseError(0, 'formulário', 'Campos não reconhecidos ou repetidos.');
  const values = z
    .object({ accountId: z.uuid(), accountVersion: integer(1), file: z.instanceof(File) })
    .parse({
      accountId: form.get('accountId'),
      accountVersion: form.get('accountVersion'),
      file: form.get('file'),
    });
  const options = statementOptionsSchema.parse(json(form.get('options'), 'opções'));
  if (!values.file.size || values.file.size > STATEMENT_FILE_LIMIT)
    throw new StatementParseError(
      0,
      'arquivo',
      'Use um arquivo não vazio de até 2 MiB; segmente extratos maiores.',
    );
  const types =
    options.format === 'CSV'
      ? [
          '',
          'text/csv',
          'application/csv',
          'text/plain',
          'application/vnd.ms-excel',
          'application/octet-stream',
        ]
      : [
          '',
          'application/x-ofx',
          'application/vnd.intu.qfx',
          'application/octet-stream',
          'text/plain',
          'text/xml',
          'application/xml',
        ];
  if (
    !values.file.name.toLowerCase().endsWith(`.${options.format.toLowerCase()}`) ||
    !types.includes(values.file.type.toLowerCase())
  )
    throw new StatementParseError(
      0,
      'arquivo',
      'Extensão ou MIME incompatível com o formato selecionado.',
    );
  const session = await requireAccess();
  const response = await session.client
    .from('accounts_read')
    .select('id,household_id,type,currency,version')
    .eq('household_id', session.membership.household_id)
    .eq('id', values.accountId)
    .single();
  const account = z
    .object({
      id: z.uuid(),
      household_id: z.uuid(),
      type: z.enum(['BANK', 'CREDIT_CARD']),
      currency: z.string(),
      version: z.number().int().positive(),
    })
    .safeParse(response.data);
  if (
    response.error ||
    !account.success ||
    account.data.household_id !== session.membership.household_id ||
    account.data.id !== values.accountId
  )
    throw new Error('FORBIDDEN');
  const parsed = parseStatementFile(new Uint8Array(await values.file.arrayBuffer()), options);
  if (parsed.sourceAccountType && parsed.sourceAccountType !== account.data.type)
    throw new StatementParseError(
      0,
      'conta',
      'O tipo da conta selecionada não corresponde ao extrato OFX.',
    );
  const { rows, ...source } = parsed;
  const manifest = statementManifestBaseSchema.parse({
    ...source,
    accountId: values.accountId,
    accountVersion: committing ? values.accountVersion : account.data.version,
  });
  return { session, manifest, rows };
}
export async function previewFileImport(form: FormData): Promise<CommandResult<FileImportPreview>> {
  try {
    const { session, manifest, rows } = await loadFile(form);
    const db = createServiceClient();
    const approvals: FileImportPreview['approvals'] = [];
    const candidates: FileImportPreview['candidates'] = [];
    const counts = { inserted: 0, unchanged: 0, review: 0, candidates: 0 };
    let batch: FileImportPreview['batch'] = null;
    for (let offset = 0; offset < rows.length; offset += STATEMENT_BATCH_SIZE) {
      const payload = statementManifestSchema.parse({
        ...manifest,
        startOrdinal: offset + 1,
        rows: rows.slice(offset, offset + STATEMENT_BATCH_SIZE),
      });
      const response = await db.rpc('preview_file_import_batch', {
        p_actor_user_id: session.membership.user_id,
        p_session_aal: session.claims.aal ?? '',
        p_payload: payload,
      });
      const result = parseResult(
        response.error ? null : response.data,
        fileImportBlockPreviewSchema,
      );
      if (!result.ok) return result;
      if (!isDeepStrictEqual(result.data.approval, payload))
        return parseResult(null, fileImportPreviewSchema);
      approvals.push(result.data.approval);
      candidates.push(...result.data.candidates);
      batch = result.data.batch;
      for (const field of ['inserted', 'unchanged', 'review', 'candidates'] as const)
        counts[field] += result.data.counts[field];
    }
    return {
      ok: true,
      data: fileImportPreviewSchema.parse({ manifest, rows, approvals, batch, counts, candidates }),
      version: batch?.version ?? 1,
      correlationId: crypto.randomUUID(),
    };
  } catch (error) {
    return failure(error);
  }
}
export async function confirmFileImport(form: FormData): Promise<CommandResult<FileImportCommit>> {
  let result: CommandResult<FileImportCommit>;
  try {
    const values = z
      .object({ startOrdinal: integer(1), version: integer(0), key: z.uuid(), reason })
      .parse({
        startOrdinal: form.get('startOrdinal'),
        version: form.get('version'),
        key: form.get('key'),
        reason: form.get('reason'),
      });
    const approved = statementManifestSchema.parse(json(form.get('approved'), 'aprovação'));
    const { session, manifest, rows } = await loadFile(form, true);
    const payload = statementManifestSchema.parse({
      ...manifest,
      startOrdinal: values.startOrdinal,
      rows: rows.slice(values.startOrdinal - 1, values.startOrdinal - 1 + STATEMENT_BATCH_SIZE),
    });
    if (!isDeepStrictEqual(payload, approved)) throw new Error('VERSION_CONFLICT');
    const response = await createServiceClient().rpc('commit_file_import_batch', {
      p_actor_user_id: session.membership.user_id,
      p_session_aal: session.claims.aal ?? '',
      p_payload: payload,
      p_approved: approved,
      p_version: values.version,
      p_key: values.key,
      p_reason: values.reason,
    });
    result = parseResult(response.error ? null : response.data, fileImportCommitSchema);
  } catch (error) {
    result = failure(error);
  }
  console.info(JSON.stringify(commandLog(result, 'import.file')));
  return result;
}
export async function previewUndoFileImport(
  batchId: unknown,
): Promise<CommandResult<z.infer<typeof fileImportUndoPreviewSchema>>> {
  try {
    const id = z.uuid().parse(batchId);
    const session = await requireAccess();
    const response = await createServiceClient().rpc('preview_undo_file_import', {
      p_actor_user_id: session.membership.user_id,
      p_session_aal: session.claims.aal ?? '',
      p_batch_id: id,
    });
    return parseResult(response.error ? null : response.data, fileImportUndoPreviewSchema);
  } catch (error) {
    return failure(error);
  }
}
export async function undoFileImport(
  input: unknown,
): Promise<CommandResult<z.infer<typeof fileImportUndoResultSchema>>> {
  let result: CommandResult<z.infer<typeof fileImportUndoResultSchema>>;
  try {
    const values = z
      .strictObject({
        batchId: z.uuid(),
        approved: fileImportUndoApprovalSchema,
        version: z.number().int().positive(),
        key: z.uuid(),
        reason,
      })
      .parse(input);
    if (values.batchId !== values.approved.batchId || values.version !== values.approved.version)
      throw new Error('VERSION_CONFLICT');
    const session = await requireAccess();
    const response = await createServiceClient().rpc('undo_file_import', {
      p_actor_user_id: session.membership.user_id,
      p_session_aal: session.claims.aal ?? '',
      p_batch_id: values.batchId,
      p_approved: values.approved,
      p_version: values.version,
      p_key: values.key,
      p_reason: values.reason,
    });
    result = parseResult(response.error ? null : response.data, fileImportUndoResultSchema);
  } catch (error) {
    result = failure(error);
  }
  console.info(JSON.stringify(commandLog(result, 'undo.file')));
  return result;
}
