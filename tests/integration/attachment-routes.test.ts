import { createHash } from 'node:crypto';
import { beforeEach, expect, test, vi } from 'vitest';
import { POST as prepare } from '@/app/api/attachments/prepare/route';
import { POST as confirm } from '@/app/api/attachments/[id]/confirm/route';
import * as downloadRoute from '@/app/api/attachments/[id]/download/route';
import { DELETE as remove } from '@/app/api/attachments/[id]/route';
import { MAX_EVIDENCE_FILE_BYTES } from '@/domain/evidence-files';

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  authRpc: vi.fn(),
  serviceRpc: vi.fn(),
  service: vi.fn(),
  bucket: vi.fn(),
  signUpload: vi.fn(),
  info: vi.fn(),
  download: vi.fn(),
  stream: vi.fn(),
  remove: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/env/server', () => ({ env: { APP_BASE_URL: 'http://127.0.0.1:3000' } }));
vi.mock('@/server/auth/access', () => ({ requireAccess: mocks.access }));
vi.mock('@/server/db/service', () => ({ createServiceClient: mocks.service }));

const base = 'http://127.0.0.1:3000';
const id = 'e1000000-0000-4000-8000-000000000001';
const targetId = 'e1000000-0000-4000-8000-000000000002';
const actor = 'e1000000-0000-4000-8000-000000000003';
const household = 'e1000000-0000-4000-8000-000000000004';
const key = 'e1000000-0000-4000-8000-000000000005';
const path = household + '/' + id;
const context = { params: Promise.resolve({ id }) };
const download = downloadRoute.POST;
const ticket = '1799999999.' + 'b'.repeat(64);
const file = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==',
  'base64',
);
const digest = createHash('sha256').update(file).digest('hex');
const expectedFile = {
  name: 'Comprovante sintético.png',
  type: 'image/png',
  size: file.byteLength,
};
const reserveInput = { target: { kind: 'OBLIGATION', id: targetId }, ...expectedFile, key };
const pending = {
  id,
  version: 1,
  state: 'PENDING',
  path,
  fileName: expectedFile.name,
  mimeType: expectedFile.type,
  sizeBytes: expectedFile.size,
  sha256: null,
};
const active = { ...pending, state: 'ACTIVE', version: 2, sha256: digest };
const deletion = { id, version: 3, path, state: 'DELETE_PENDING', removalReady: false };

function request(route: string, body?: unknown, method = 'POST', origin = base) {
  return new Request(base + '/api/attachments/' + route, {
    method,
    headers: { origin, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function success(data: unknown, version = 1) {
  return { error: null, data: { ok: true, data, correlationId: key, version } };
}

function failure(code: string) {
  return { error: null, data: { ok: false, code, correlationId: key, message: 'Indisponível' } };
}

const response = (value: unknown) => ({ abortSignal: async () => value });

function fileStream(bytes: Uint8Array) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.access.mockResolvedValue({
    client: { rpc: mocks.authRpc },
    membership: {
      user_id: actor,
      household_id: household,
      shared_policy_accepted_at: 'now',
      accepted_policy_version: 1,
      shared_policy_version: 1,
    },
    claims: { aal: 'aal2' },
  });
  mocks.service.mockReturnValue({ rpc: mocks.serviceRpc, storage: { from: mocks.bucket } });
  mocks.bucket.mockReturnValue({
    createSignedUploadUrl: mocks.signUpload,
    info: mocks.info,
    download: mocks.download,
    remove: mocks.remove,
  });
  mocks.authRpc.mockImplementation((name: string) => {
    const payloads = {
      reserve_financial_evidence: success({
        id,
        version: 1,
        path,
        mimeType: 'image/png',
        uploadAllowed: true,
      }),
      authorize_financial_evidence: success(pending),
      issue_financial_evidence_download: success({ id, token: ticket }, 2),
      consume_financial_evidence_download: success(active, 2),
      request_delete_financial_evidence: success(deletion, 3),
    };
    return response(payloads[name as keyof typeof payloads]);
  });
  mocks.serviceRpc.mockImplementation((name: string) =>
    response(success({ id }, name === 'finish_delete_financial_evidence' ? 4 : 2)),
  );
  mocks.signUpload.mockResolvedValue({
    data: { path, signedUrl: 'https://storage.invalid/omit', token: 'synthetic-upload' },
    error: null,
  });
  mocks.info.mockResolvedValue({
    data: { contentType: 'image/png', size: file.length },
    error: null,
  });
  mocks.download.mockReturnValue({ asStream: mocks.stream });
  mocks.stream.mockImplementation(async () => ({ data: fileStream(file), error: null }));
  mocks.remove.mockResolvedValue({ data: [], error: null });
});

test('reserva somente metadados e devolve token de upload direto sem overwrite', async () => {
  const result = await prepare(request('prepare', reserveInput));
  expect(result.status).toBe(200);
  expect(result.headers.get('cache-control')).toBe('private, no-store');
  expect(await result.json()).toMatchObject({
    ok: true,
    data: { id, version: 1, path, mimeType: 'image/png', uploadToken: 'synthetic-upload' },
  });
  expect(mocks.authRpc).toHaveBeenCalledWith('reserve_financial_evidence', {
    p_payload: { target: reserveInput.target, ...expectedFile },
    p_key: key,
  });
  expect(mocks.bucket).toHaveBeenCalledWith('financial-evidence');
  expect(mocks.signUpload).toHaveBeenCalledWith(path, { upsert: false });
});

test('nega sessões e origem externas, e valida tamanho e MIME antes de chamar Storage', async () => {
  expect(
    (await prepare(request('prepare', reserveInput, 'POST', 'https://other.invalid'))).status,
  ).toBe(403);
  expect(mocks.access).not.toHaveBeenCalled();
  mocks.access.mockRejectedValueOnce(new Error('AUTH_REQUIRED'));
  expect((await prepare(request('prepare', reserveInput))).status).toBe(401);
  mocks.access.mockRejectedValueOnce(new Error('MFA_REQUIRED'));
  expect((await prepare(request('prepare', reserveInput))).status).toBe(403);
  mocks.access.mockResolvedValueOnce({ membership: { shared_policy_accepted_at: null } });
  expect((await prepare(request('prepare', reserveInput))).status).toBe(403);
  for (const input of [
    { size: MAX_EVIDENCE_FILE_BYTES + 1 },
    { type: 'application/pdf' },
    { path },
  ]) {
    expect((await prepare(request('prepare', { ...reserveInput, ...input }))).status).toBe(400);
  }
  expect(mocks.authRpc).not.toHaveBeenCalled();
  expect(mocks.service).not.toHaveBeenCalled();
});

test('US-11-01: quota de anexos impede a emissão de um token e mantém o aviso da reserva', async () => {
  const blocked = failure('QUOTA_BLOCKED');
  blocked.data.message = 'O limite de anexos foi atingido. Confira a capacidade em Operação.';
  mocks.authRpc.mockReturnValueOnce(response(blocked));
  const result = await prepare(request('prepare', reserveInput));
  expect(result.status).toBe(409);
  expect(result.headers.get('cache-control')).toBe('private, no-store');
  expect(await result.json()).toEqual(blocked.data);
  expect(mocks.service).not.toHaveBeenCalled();
});

test('nega vínculo estrangeiro e devolve reserva original após a janela de emissão', async () => {
  mocks.authRpc.mockReturnValueOnce(response(failure('FORBIDDEN')));
  expect((await prepare(request('prepare', reserveInput))).status).toBe(404);
  mocks.authRpc.mockReturnValueOnce(
    response(success({ id, version: 1, path, mimeType: 'image/png', uploadAllowed: false })),
  );
  const replay = await prepare(request('prepare', reserveInput));
  expect(replay.status).toBe(200);
  expect(await replay.json()).toMatchObject({
    ok: true,
    version: 1,
    data: { id, version: 1, path, mimeType: 'image/png', uploadToken: null },
  });
  expect(mocks.service).not.toHaveBeenCalled();
  expect(mocks.signUpload).not.toHaveBeenCalled();
});

test('confirma com SHA-256 dos bytes reais e ator derivado da sessão', async () => {
  const result = await confirm(request(id + '/confirm', { version: 1, key }), context);
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ data: { id }, version: 2 });
  expect(mocks.authRpc).toHaveBeenCalledWith('authorize_financial_evidence', {
    p_id: id,
    p_purpose: 'CONFIRM',
  });
  expect(mocks.serviceRpc).toHaveBeenCalledWith('finalize_financial_evidence', {
    p_id: id,
    p_version: 1,
    p_key: key,
    p_actor_user_id: actor,
    p_session_aal: 'aal2',
    p_sha256: digest,
  });
  expect(mocks.info).toHaveBeenCalledWith(path);
  expect(mocks.download).toHaveBeenCalledWith(
    path,
    {},
    expect.objectContaining({ cache: 'no-store', signal: expect.any(AbortSignal) }),
  );
});

test('repetição pede replay do RPC com hash salvo sem reler ou publicar o hash', async () => {
  mocks.authRpc.mockReturnValue(response(success(active, 2)));
  const result = await confirm(request(id + '/confirm', { version: 1, key }), context);
  expect(result.status).toBe(200);
  expect(await result.text()).not.toContain(digest);
  expect(mocks.serviceRpc).toHaveBeenCalledWith(
    'finalize_financial_evidence',
    expect.objectContaining({
      p_id: id,
      p_version: 1,
      p_key: key,
      p_sha256: digest,
    }),
  );
  expect(mocks.info).not.toHaveBeenCalled();
  expect(mocks.download).not.toHaveBeenCalled();
});

test('confirmação recusa perda de CAS, anexo de outra família e upload ausente', async () => {
  mocks.authRpc.mockReturnValueOnce(response(failure('FORBIDDEN')));
  expect((await confirm(request(id + '/confirm', { version: 1, key }), context)).status).toBe(404);
  expect(mocks.service).not.toHaveBeenCalled();
  expect((await confirm(request(id + '/confirm', { version: 2, key }), context)).status).toBe(409);
  expect(mocks.service).not.toHaveBeenCalled();
  mocks.info.mockResolvedValueOnce({ data: null, error: { status: 404, code: 'NoSuchKey' } });
  expect((await confirm(request(id + '/confirm', { version: 1, key }), context)).status).toBe(409);
  expect(mocks.serviceRpc).not.toHaveBeenCalled();
});

test('confirmação recusa MIME do objeto divergente, bytes incompletos e excesso de bytes', async () => {
  mocks.info.mockResolvedValueOnce({
    data: { contentType: 'image/jpeg', size: file.length },
    error: null,
  });
  expect((await confirm(request(id + '/confirm', { version: 1, key }), context)).status).toBe(422);
  expect(mocks.download).not.toHaveBeenCalled();
  for (const bytes of [
    file.subarray(0, 12),
    Buffer.concat([file, Buffer.from('a')]),
    Buffer.alloc(file.length),
  ]) {
    mocks.stream.mockResolvedValueOnce({ data: fileStream(bytes), error: null });
    expect((await confirm(request(id + '/confirm', { version: 1, key }), context)).status).toBe(
      422,
    );
  }
  expect(mocks.serviceRpc).not.toHaveBeenCalled();
});

test('download aceita somente POST com origem exata, sem ticket nem parâmetros', async () => {
  expect(downloadRoute).not.toHaveProperty('GET');
  expect(downloadRoute).not.toHaveProperty('HEAD');
  expect(
    (await download(request(id + '/download', undefined, 'POST', 'https://other.invalid'), context))
      .status,
  ).toBe(403);
  expect(
    (
      await download(
        new Request(base + '/api/attachments/' + id + '/download', { method: 'POST' }),
        context,
      )
    ).status,
  ).toBe(403);
  expect(mocks.access).not.toHaveBeenCalled();
  for (const query of ['?token=' + ticket, '?outra=consulta']) {
    const result = await download(request(id + '/download' + query), context);
    expect(result.status).toBe(404);
    expect(await result.text()).not.toContain(ticket);
  }
  expect(mocks.authRpc).not.toHaveBeenCalled();
  expect(mocks.service).not.toHaveBeenCalled();
});

test('download exige membro ativo, AAL2, aceite vigente e acesso ao vínculo', async () => {
  mocks.access.mockRejectedValueOnce(new Error('AUTH_REQUIRED'));
  expect((await download(request(id + '/download'), context)).status).toBe(401);
  for (const code of ['MFA_REQUIRED', 'FORBIDDEN']) {
    mocks.access.mockRejectedValueOnce(new Error(code));
    expect((await download(request(id + '/download'), context)).status).toBe(403);
  }
  mocks.access.mockResolvedValueOnce({
    membership: {
      shared_policy_accepted_at: 'now',
      accepted_policy_version: 1,
      shared_policy_version: 2,
    },
  });
  expect((await download(request(id + '/download'), context)).status).toBe(403);
  expect(mocks.authRpc).not.toHaveBeenCalled();

  mocks.authRpc.mockReturnValueOnce(response(failure('FORBIDDEN')));
  expect((await download(request(id + '/download'), context)).status).toBe(404);
  expect(mocks.service).not.toHaveBeenCalled();
});

test('autoriza e consome ticket na mesma sessão, retornando somente stream privado', async () => {
  let complete: ((chunk: Uint8Array) => void) | undefined;
  mocks.stream.mockResolvedValueOnce({
    data: new ReadableStream({
      start(controller) {
        complete = (chunk) => {
          controller.enqueue(chunk);
          controller.close();
        };
      },
    }),
    error: null,
  });
  const result = await download(request(id + '/download'), context);
  expect(result.status).toBe(200);
  expect(result.headers.get('content-type')).toBe('application/octet-stream');
  expect(result.headers.get('content-disposition')).toBe(
    "attachment; filename*=UTF-8''Comprovante%20sint%C3%A9tico.png",
  );
  expect(result.headers.get('x-content-type-options')).toBe('nosniff');
  expect(result.headers.get('cache-control')).toBe('private, no-store');
  expect(result.headers.get('referrer-policy')).toBe('no-referrer');
  expect(result.headers.get('location')).toBeNull();
  expect(JSON.stringify([...result.headers])).not.toContain(ticket);
  expect(mocks.access).toHaveBeenCalledTimes(1);
  expect(mocks.authRpc.mock.calls).toEqual([
    ['issue_financial_evidence_download', { p_id: id }],
    ['consume_financial_evidence_download', { p_id: id, p_token: ticket }],
  ]);
  expect(mocks.serviceRpc).not.toHaveBeenCalled();
  expect(mocks.info).toHaveBeenCalledExactlyOnceWith(path);
  expect(mocks.download).toHaveBeenCalledWith(
    path,
    {},
    expect.objectContaining({ cache: 'no-store', signal: expect.any(AbortSignal) }),
  );
  complete?.(file);
  expect(Buffer.from(await result.arrayBuffer())).toEqual(file);
});

test('download oculta ticket inválido e não lê objeto alheio ou metadado inválido', async () => {
  for (const consumed of [
    failure('FORBIDDEN'),
    success(pending),
    success({ ...active, path: actor + '/' + id }),
  ]) {
    mocks.authRpc
      .mockReturnValueOnce(response(success({ id, token: ticket }, 2)))
      .mockReturnValueOnce(response(consumed));
    const result = await download(request(id + '/download'), context);
    expect(result.status).toBe(404);
    expect(await result.text()).not.toContain(ticket);
  }
  expect(mocks.service).not.toHaveBeenCalled();
  for (const info of [
    { data: null, error: { status: 404, code: 'NoSuchKey' } },
    { data: { contentType: expectedFile.type, size: file.length + 1 }, error: null },
    { data: { contentType: 'text/html', size: file.length }, error: null },
  ]) {
    mocks.info.mockResolvedValueOnce(info);
    expect((await download(request(id + '/download'), context)).ok).toBe(false);
  }
  expect(mocks.download).not.toHaveBeenCalled();
});

test('download entrega 5 MiB e rejeita corpo maior ou truncado sem acumular bytes', async () => {
  const size = MAX_EVIDENCE_FILE_BYTES;
  mocks.authRpc
    .mockReturnValueOnce(response(success({ id, token: ticket }, 2)))
    .mockReturnValueOnce(response(success({ ...active, sizeBytes: size }, 2)));
  mocks.info.mockResolvedValueOnce({
    data: { contentType: expectedFile.type, size },
    error: null,
  });
  mocks.stream.mockResolvedValueOnce({ data: fileStream(new Uint8Array(size)), error: null });
  const limit = await download(request(id + '/download'), context);
  expect((await limit.arrayBuffer()).byteLength).toBe(size);

  for (const amount of [file.length - 1, file.length + 1]) {
    mocks.stream.mockResolvedValueOnce({ data: fileStream(new Uint8Array(amount)), error: null });
    const invalid = await download(request(id + '/download'), context);
    await expect(invalid.arrayBuffer()).rejects.toThrow();
  }
});

test('cancelar o download interrompe a leitura do Storage', async () => {
  const abort = new AbortController();
  const cancel = vi.fn();
  mocks.stream.mockResolvedValueOnce({ data: new ReadableStream({ cancel }), error: null });
  const result = await download(
    new Request(base + '/api/attachments/' + id + '/download', {
      method: 'POST',
      headers: { origin: base },
      signal: abort.signal,
    }),
    context,
  );
  const reading = result.arrayBuffer();
  abort.abort();
  await expect(reading).rejects.toThrow();
  expect(cancel).toHaveBeenCalledOnce();
});
test('exclusão exige confirmação e aguarda expirar capacidade de upload antes de remover', async () => {
  const body = { version: 2, key, reason: 'Comprovante em duplicidade.', confirmed: true };
  expect((await remove(request(id, { ...body, confirmed: false }, 'DELETE'), context)).status).toBe(
    400,
  );
  expect(mocks.authRpc).not.toHaveBeenCalled();
  const waiting = await remove(request(id, body, 'DELETE'), context);
  expect(waiting.status).toBe(202);
  expect(await waiting.json()).toMatchObject({ data: { id, state: 'DELETE_PENDING' }, version: 3 });
  expect(mocks.authRpc).toHaveBeenCalledWith('request_delete_financial_evidence', {
    p_id: id,
    p_version: 2,
    p_key: key,
    p_reason: body.reason,
    p_confirmed: true,
  });
  expect(mocks.remove).not.toHaveBeenCalled();

  mocks.authRpc.mockReturnValueOnce(response(success({ ...deletion, removalReady: true }, 3)));
  const completed = await remove(request(id, body, 'DELETE'), context);
  expect(completed.status).toBe(200);
  expect(await completed.json()).toMatchObject({ data: { id, state: 'DELETED' }, version: 4 });
  expect(mocks.remove).toHaveBeenCalledWith([path]);
  expect(mocks.serviceRpc).toHaveBeenCalledWith('finish_delete_financial_evidence', {
    p_id: id,
    p_version: 3,
  });
});

test('download reconhece URL com UUID válido em maiúsculas sem mudar o caminho canônico', async () => {
  const upper = id.toUpperCase();
  const result = await download(request(upper + '/download'), {
    params: Promise.resolve({ id: upper }),
  });
  expect(result.status).toBe(200);
  expect(mocks.authRpc).toHaveBeenCalledWith('consume_financial_evidence_download', {
    p_id: id,
    p_token: ticket,
  });
  expect(Buffer.from(await result.arrayBuffer())).toEqual(file);
});
