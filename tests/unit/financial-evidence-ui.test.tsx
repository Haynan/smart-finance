// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { HiddenValues } from '@/components/privacy';
import {
  FinancialEvidencePanel,
  type FinancialEvidenceAttachment,
} from '@/components/financial-evidence/financial-evidence-panel';

const { bucket, upload, refresh } = vi.hoisted(() => ({
  bucket: vi.fn(),
  upload: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@/lib/auth/browser', () => ({ createAuthBrowser: () => ({ storage: { from: bucket } }) }));
const request = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.stubGlobal('fetch', request);
  bucket.mockReturnValue({ uploadToSignedUrl: upload });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const obligationId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const household = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const correlationId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const target = { kind: 'OBLIGATION' as const, id: obligationId };
const path = household + '/' + id;
const doc = new File(['fixture'], 'recibo-sintetico.pdf', { type: 'application/pdf' });
const attachment: FinancialEvidenceAttachment = {
  id,
  version: 2,
  fileName: doc.name,
  mimeType: doc.type,
  sizeBytes: doc.size,
  createdAt: '2070-04-12T12:00:00.000Z',
  state: 'ACTIVE',
};
const downloadEndpoint = '/api/attachments/' + id + '/download';

function success(data: unknown, version: number, status = 200) {
  return Response.json({ ok: true, correlationId, version, data }, { status });
}

function reservation(uploadToken: string | null = 'signed-upload-token') {
  return success({ id, version: 1, path, uploadToken, mimeType: doc.type }, 1);
}

function view(
  attachments: FinancialEvidenceAttachment[] = [],
  hidden = false,
  allowUpload?: boolean,
) {
  return (
    <HiddenValues.Provider value={hidden}>
      <FinancialEvidencePanel target={target} attachments={attachments} allowUpload={allowUpload} />
    </HiddenValues.Provider>
  );
}

function choose(file = doc) {
  fireEvent.change(screen.getByLabelText('Arquivo do comprovante'), { target: { files: [file] } });
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

function body(requestIndex: number) {
  return JSON.parse(String(request.mock.calls[requestIndex][1]?.body)) as Record<string, unknown>;
}

it('valida o tipo e o tamanho antes de reservar o arquivo', () => {
  render(view());
  choose(new File(['fixture'], 'receita.pdf', { type: 'text/html' }));
  expect(screen.getByRole('alert')).toHaveTextContent(/PDF, JPEG ou PNG/);
  expect(request).not.toHaveBeenCalled();
  choose(new File([new Uint8Array(5_242_881)], 'grande.pdf', { type: 'application/pdf' }));
  expect(screen.getByRole('alert')).toHaveTextContent(/5 MiB/);
  expect(request).not.toHaveBeenCalled();
});

it('retoma a confirmação incerta usando o mesmo anexo, versão e chave', async () => {
  request
    .mockResolvedValueOnce(reservation())
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(success({ id }, 2));
  upload.mockResolvedValueOnce({ error: null });
  render(view());
  choose();
  click('Anexar comprovante');
  expect(await screen.findByRole('alert')).toHaveTextContent(/retom/i);
  expect(request.mock.calls[0][0]).toBe('/api/attachments/prepare');
  expect(body(0)).toEqual({
    target,
    name: doc.name,
    type: doc.type,
    size: doc.size,
    key: expect.any(String),
  });
  expect(bucket).toHaveBeenCalledWith('financial-evidence');
  expect(upload).toHaveBeenCalledExactlyOnceWith(path, 'signed-upload-token', doc, {
    contentType: doc.type,
    cacheControl: '0',
  });
  click('Retomar envio');
  expect(await screen.findByText('Comprovante anexado.')).toBeVisible();
  const confirmations = request.mock.calls.slice(1).map(([url]) => url);
  expect(confirmations).toEqual(Array(2).fill('/api/attachments/' + id + '/confirm'));
  expect(body(2)).toEqual({ version: 1, key: body(1).key });
  expect(upload).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('repete a mesma reserva quando a resposta cai e confirma sem reenviar com token nulo', async () => {
  request
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(reservation(null))
    .mockResolvedValueOnce(success({ id }, 2));
  render(view());
  choose();
  click('Anexar comprovante');
  expect(await screen.findByRole('alert')).toHaveTextContent(/retom/i);
  click('Retomar envio');
  expect(await screen.findByText('Comprovante anexado.')).toBeVisible();
  expect(body(0)).toEqual(body(1));
  expect(upload).not.toHaveBeenCalled();
  expect(request.mock.calls[2][0]).toBe('/api/attachments/' + id + '/confirm');
});

function downloaded(contents: BodyInit = 'fixture') {
  return new Response(contents, {
    headers: { 'content-type': 'application/octet-stream' },
  });
}

function spyDownload() {
  const create = vi.fn(() => 'blob:' + location.origin + '/comprovante-sintetico');
  const revoke = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );
  const open = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    expect(this.getAttribute('download')).toBe(doc.name);
    expect(this.rel).toBe('noreferrer');
    expect(this.href).toBe('blob:' + location.origin + '/comprovante-sintetico');
  });
  return { create, revoke, open };
}

it('baixa por POST binário só após ação humana e revoga o URL temporário', async () => {
  request.mockResolvedValueOnce(downloaded());
  const { create, revoke, open } = spyDownload();
  render(view([attachment]));
  const trigger = screen.getByRole('button', { name: 'Baixar ' + doc.name });
  trigger.focus();
  expect(screen.queryByRole('link')).toBeNull();
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  expect(request).toHaveBeenCalledExactlyOnceWith(
    downloadEndpoint,
    expect.objectContaining({
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: expect.any(AbortSignal),
    }),
  );
  expect(create.mock.calls[0]).toEqual([expect.objectContaining({ size: doc.size })]);
  await waitFor(() =>
    expect(revoke).toHaveBeenCalledExactlyOnceWith(
      'blob:' + location.origin + '/comprovante-sintetico',
    ),
  );
  expect(trigger).toHaveFocus();
  expect(screen.queryByRole('link')).toBeNull();
});

it.each([
  () => success({ url: downloadEndpoint + '?token=abc' }, 2),
  () => downloaded('curto'),
  () => downloaded(new Uint8Array(5_242_881)),
])('recusa corpo de download inesperado e foca o alerta', async (reply) => {
  request.mockResolvedValueOnce(reply());
  const { create, open } = spyDownload();
  render(view([attachment]));
  click('Baixar ' + doc.name);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(/download/i);
  expect(alert).toHaveFocus();
  expect(create).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it('explica a indisponibilidade de acesso ao comprovante sem realizar download', async () => {
  request.mockResolvedValueOnce(new Response(null, { status: 404 }));
  const { open } = spyDownload();
  render(view([attachment]));
  click('Baixar ' + doc.name);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Comprovante ou autorização indisponível.');
  expect(alert).toHaveFocus();
  expect(open).not.toHaveBeenCalled();
});

it.each(['ocultar', 'cancelar'])('interrompe o corpo e dispensa download ao %s', async (action) => {
  const cancel = vi.fn();
  request.mockResolvedValueOnce(downloaded(new ReadableStream({ cancel })));
  const { create, open } = spyDownload();
  const { rerender } = render(view([attachment]));
  click('Baixar ' + doc.name);
  const cancelButton = await screen.findByRole('button', {
    name: 'Cancelar download de ' + doc.name,
  });
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(false);
  if (action === 'ocultar') {
    rerender(view([attachment], true));
  } else {
    cancelButton.focus();
    fireEvent.click(cancelButton);
    expect(await screen.findByRole('button', { name: 'Baixar ' + doc.name })).toHaveFocus();
  }
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  expect(screen.queryByRole('alert')).toBeNull();
  expect(create).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});
it('oculta nomes e ações, mantém seleção ao voltar e identifica acesso suspenso', () => {
  const pending = { ...attachment, state: 'DELETE_PENDING' as const };
  const { rerender } = render(view([pending]));
  expect(screen.getByText('Remoção pendente. Acesso suspenso.')).toBeVisible();
  expect(screen.queryByRole('button', { name: /Baixar|Remover/ })).toBeNull();
  const selected = new File(['outro'], 'outro-sintetico.png', { type: 'image/png' });
  choose(selected);
  rerender(view([pending], true));
  expect(screen.queryByText(pending.fileName)).toBeNull();
  expect(screen.queryByText(selected.name)).toBeNull();
  expect(screen.queryByLabelText('Arquivo do comprovante')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
  rerender(view([pending]));
  expect(screen.getByText(selected.name)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Anexar comprovante' })).toBeEnabled();
});

it('mantém ações dos comprovantes históricos e oculta upload em compromisso inativo', () => {
  render(view([attachment], false, false));
  expect(screen.queryByLabelText('Arquivo do comprovante')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Anexar comprovante' })).toBeNull();
  expect(
    screen.getByText('Os comprovantes deste compromisso inativo ficam no histórico.'),
  ).toBeVisible();
  expect(screen.getByText(doc.name)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Baixar ' + doc.name })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Remover ' + doc.name })).toBeEnabled();
});

it('exige motivo e confirmação humana, repete a remoção incerta e suspende acesso em 202', async () => {
  request
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(success({ id, state: 'DELETE_PENDING' }, 3, 202));
  render(view([attachment]));
  click('Remover ' + doc.name);
  const reason = screen.getByLabelText('Motivo da remoção');
  click('Confirmar remoção');
  expect(await screen.findByRole('alert')).toHaveTextContent(/motivo/i);
  expect(reason).toHaveFocus();
  expect(request).not.toHaveBeenCalled();
  fireEvent.change(reason, { target: { value: 'Anexo sintético duplicado' } });
  click('Confirmar remoção');
  const dialog = within(await screen.findByRole('dialog', { name: 'Remover comprovante' }));
  expect(dialog.getByRole('heading', { name: 'Remover comprovante' })).toHaveFocus();
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent(/não confirmad/i);
  fireEvent.click(dialog.getByRole('button', { name: 'Confirmar' }));
  expect(await screen.findByText('Remoção pendente. Acesso suspenso.')).toBeVisible();
  expect(request.mock.calls[0][0]).toBe('/api/attachments/' + id);
  expect(request.mock.calls[0][1]?.method).toBe('DELETE');
  expect(body(0)).toEqual({
    version: 2,
    reason: 'Anexo sintético duplicado',
    confirmed: true,
    key: expect.any(String),
  });
  expect(body(1)).toEqual(body(0));
  expect(screen.queryByRole('button', { name: /Baixar|Remover/ })).toBeNull();
  expect(refresh).toHaveBeenCalledTimes(1);
});
