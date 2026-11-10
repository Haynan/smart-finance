import { beforeEach, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  previewFileImport,
  confirmFileImport,
  previewUndoFileImport,
  undoFileImport,
} from '@/app/app/importacoes/actions';
import type { StatementManifest } from '@/domain/statement-import';

const mocks = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.access }));
vi.mock('@/server/db/service', () => ({ createServiceClient: () => ({ rpc: mocks.rpc }) }));
const id = '11111111-1111-4111-8111-111111111111';
const options = {
  format: 'CSV',
  encoding: 'utf-8',
  delimiter: ';',
  hasHeader: true,
  dateFormat: 'BR',
  numberFormat: 'PT_BR',
  currency: 'BRL',
  columns: { date: 0, description: 1, amount: 2 },
  direction: { mode: 'SIGNED' },
};
const counts = { inserted: 1, unchanged: 0, review: 0, candidates: 0 };
let account: {
  id: string;
  household_id: string;
  type: string;
  currency: string;
  version: number;
} | null;
const success = (data: unknown, version = 1) => ({
  data: { ok: true, data, version, correlationId: id },
  error: null,
});
function upload(
  content = 'Data;Descrição;Valor\n10/11/2026;Compra sintética;-120,95\n',
  name = 'sintetico.csv',
  type = 'text/csv',
) {
  const form = new FormData();
  form.set('file', new File([content], name, { type }));
  form.set('accountId', id);
  form.set('accountVersion', '1');
  form.set('options', JSON.stringify(options));
  return form;
}
beforeEach(() => {
  vi.clearAllMocks();
  account = { id, household_id: id, type: 'BANK', currency: 'BRL', version: 1 };
  const query = {
    select: () => query,
    eq: () => query,
    single: async () => ({ data: account, error: null }),
  };
  mocks.access.mockResolvedValue({
    membership: { user_id: id, household_id: id },
    claims: { aal: 'aal2' },
    client: { from: () => query },
  });
  mocks.rpc.mockImplementation(
    async (name: string, args: { p_payload?: StatementManifest; p_batch_id?: string }) => {
      const payload = args.p_payload;
      if (name === 'preview_file_import_batch')
        return success({
          approval: payload,
          batch: null,
          counts: { ...counts, inserted: payload!.rows.length },
          candidates: [],
        });
      if (name === 'commit_file_import_batch')
        return success({
          batchId: id,
          state: 'COMPLETE',
          nextOrdinal: payload!.totalRows + 1,
          totalRows: payload!.totalRows,
          ...counts,
        });
      if (name === 'preview_undo_file_import')
        return success({
          approval: { batchId: id, version: 1, transactionIds: [id], transactionVersions: [1] },
          rows: 1,
          blocked: null,
        });
      return success({ batchId: args.p_batch_id, state: 'UNDONE', rows: 1 }, 2);
    },
  );
});
test('US-04-06: prévia lê arquivo original, agrega blocos200 e nunca faz gravação financeira', async () => {
  const result = await previewFileImport(
    upload('Data;Descrição;Valor\n' + '10/11/2026;Compra legítima;-1,00\n'.repeat(201)),
  );
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.data.rows).toHaveLength(201);
  expect(result.data.approvals.map((block) => block.rows.length)).toEqual([200, 1]);
  expect(result.data.counts.inserted).toBe(201);
  expect(mocks.rpc.mock.calls.map(([name]) => name)).toEqual([
    'preview_file_import_batch',
    'preview_file_import_batch',
  ]);
  expect(mocks.rpc.mock.calls[0][1]).toMatchObject({ p_actor_user_id: id, p_session_aal: 'aal2' });
});
test('US-04-06: confirmação recalcula manifesto e recusa valores, hash ou mapeamento alterados', async () => {
  const form = upload();
  const preview = await previewFileImport(form);
  expect(preview.ok).toBe(true);
  if (!preview.ok) return;
  const approved = preview.data.approvals[0];
  form.set('startOrdinal', '1');
  form.set('version', '0');
  form.set('key', id);
  form.set('reason', 'Importar extrato sintético');
  form.set('approved', JSON.stringify(approved));
  expect(await confirmFileImport(form)).toMatchObject({
    ok: true,
    data: { batchId: id, state: 'COMPLETE' },
  });
  expect(mocks.rpc).toHaveBeenCalledWith(
    'commit_file_import_batch',
    expect.objectContaining({ p_payload: approved, p_approved: approved, p_version: 0, p_key: id }),
  );
  for (const tampered of [
    { ...approved, fileHash: 'f'.repeat(64) },
    { ...approved, rows: [{ ...approved.rows[0], originalCents: '-1', cents: '1' }] },
  ]) {
    mocks.rpc.mockClear();
    form.set('approved', JSON.stringify(tampered));
    expect(await confirmFileImport(form)).toMatchObject({ ok: false, code: 'VERSION_CONFLICT' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  }
});
test('US-04-06: retry de resposta perdida alcança recibo SQL antes de recusar versão atualizada da conta', async () => {
  const form = upload();
  const preview = await previewFileImport(form);
  expect(preview.ok).toBe(true);
  if (!preview.ok) return;
  form.set('startOrdinal', '1');
  form.set('version', '0');
  form.set('key', id);
  form.set('reason', 'Importar extrato sintético');
  form.set('approved', JSON.stringify(preview.data.approvals[0]));
  let effects = 0;
  let savedKey: string | null = null;
  const receipt = success({
    batchId: id,
    state: 'COMPLETE',
    nextOrdinal: 2,
    totalRows: 1,
    ...counts,
  });
  mocks.rpc.mockImplementation(
    async (_name: string, args: { p_key: string; p_payload: StatementManifest }) => {
      if (args.p_key === savedKey) return receipt;
      if (args.p_payload.accountVersion !== account!.version)
        return {
          data: {
            ok: false,
            code: 'VERSION_CONFLICT',
            message: 'A conta mudou.',
            correlationId: id,
          },
          error: null,
        };
      savedKey = args.p_key;
      effects++;
      return receipt;
    },
  );
  expect(await confirmFileImport(form)).toMatchObject({ ok: true });
  account!.version = 2;
  expect(await confirmFileImport(form)).toMatchObject({ ok: true, data: { state: 'COMPLETE' } });
  expect(effects).toBe(1);
  form.set('key', '22222222-2222-4222-8222-222222222222');
  expect(await confirmFileImport(form)).toMatchObject({ ok: false, code: 'VERSION_CONFLICT' });
  expect(effects).toBe(1);
});
test('US-04-06: sessão, conta, tipo, versão e MIME são conferidos antes de RPC e sem HTTP externo', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  try {
    mocks.access.mockRejectedValueOnce(new Error('MFA_REQUIRED'));
    expect(await previewFileImport(upload())).toMatchObject({ ok: false, code: 'MFA_REQUIRED' });
    account = null;
    expect(await previewFileImport(upload())).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    account = { id, household_id: id, type: 'CASH', currency: 'BRL', version: 1 };
    expect(await previewFileImport(upload())).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    account.type = 'BANK';
    expect(
      await previewFileImport(upload('Data;Descrição;Valor\n', 's.csv', 'text/html')),
    ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});
test('US-04-06: nova prévia usa versão atual da conta mantendo arquivo e mapeamento', async () => {
  const form = upload();
  const previous = await previewFileImport(form);
  account!.version = 2;
  const refreshed = await previewFileImport(form);
  expect(previous.ok).toBe(true);
  expect(refreshed.ok).toBe(true);
  if (!previous.ok || !refreshed.ok) return;
  expect(refreshed.data.manifest.accountVersion).toBe(2);
  expect(refreshed.data.manifest.fileHash).toBe(previous.data.manifest.fileHash);
  expect(refreshed.data.manifest.mappingHash).toBe(previous.data.manifest.mappingHash);
});
test('US-04-06: fonte OFX BANK/CREDIT_CARD incompatível com conta selecionada falha antes de RPC', async () => {
  for (const [fixture, type] of [
    ['bank.ofx', 'CREDIT_CARD'],
    ['card.ofx', 'BANK'],
  ]) {
    account!.type = type;
    const form = upload(
      readFileSync(new URL(`../fixtures/statements/${fixture}`, import.meta.url), 'utf-8'),
      fixture,
      'application/x-ofx',
    );
    form.set('options', JSON.stringify({ format: 'OFX', encoding: 'utf-8' }));
    expect(await previewFileImport(form)).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  }
  expect(mocks.rpc).not.toHaveBeenCalled();
});
test('US-04-06: tamanho, erros de linha/campo, campos forjados e resposta RPC inválida são seguros', async () => {
  const form = upload('Data;Descrição;Valor\n31/02/2026;Compra;10,00\n');
  expect(await previewFileImport(form)).toMatchObject({
    ok: false,
    code: 'VALIDATION_ERROR',
    message: expect.stringMatching(/Linha lógica 1, campo data/),
  });
  form.set('file', new File([new Uint8Array(2097153)], 'grande.csv', { type: 'text/csv' }));
  expect(await previewFileImport(form)).toMatchObject({
    ok: false,
    message: expect.stringMatching(/2 MiB/),
  });
  const forged = upload();
  forged.set('rows', JSON.stringify([{ cents: '1' }]));
  expect(await previewFileImport(forged)).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  expect(
    await previewFileImport(
      upload(
        'Data;Descrição;Valor\n10/11/2026;Compra\u0000binária;1,00\n',
        'binario.csv',
        'application/octet-stream',
      ),
    ),
  ).toMatchObject({
    ok: false,
    code: 'VALIDATION_ERROR',
    message: expect.stringMatching(/campo arquivo/),
  });
  mocks.rpc.mockResolvedValue({ data: { raw: 'synthetic-private-detail' }, error: null });
  expect(await previewFileImport(upload())).toMatchObject({
    ok: false,
    code: 'PROVIDER_UNAVAILABLE',
  });
});
test('US-04-06: desfazer usa prévia/versão/motivo com ator real e não toca pagamentos diretamente', async () => {
  const preview = await previewUndoFileImport(id);
  expect(preview.ok).toBe(true);
  if (!preview.ok) return;
  const result = await undoFileImport({
    batchId: id,
    approved: preview.data.approval,
    version: 1,
    key: id,
    reason: 'Desfazer lote sintético',
  });
  expect(result).toMatchObject({ ok: true, data: { state: 'UNDONE', rows: 1 } });
  expect(mocks.rpc).toHaveBeenCalledWith('undo_file_import', {
    p_actor_user_id: id,
    p_session_aal: 'aal2',
    p_batch_id: id,
    p_approved: preview.data.approval,
    p_version: 1,
    p_key: id,
    p_reason: 'Desfazer lote sintético',
  });
  expect(
    await undoFileImport({
      batchId: id,
      approved: preview.data.approval,
      version: 1,
      key: id,
      reason: '',
    }),
  ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
});
