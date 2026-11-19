import { z } from 'zod';
import { validateEvidenceFileMetadata } from '@/domain/evidence-files';
import { parseResult } from '@/server/commands/result';

export const idResult = z.object({ id: z.uuid() });
export const preparedFile = idResult
  .extend({
    version: z.number().int().positive(),
    path: z.string(),
    mimeType: z.enum(['application/pdf', 'image/jpeg', 'image/png']),
    uploadToken: z.string().min(1).nullable(),
  })
  .refine(({ path, id }) => {
    const [household, attachment, ...rest] = path.split('/');
    return rest.length === 0 && attachment === id && z.uuid().safeParse(household).success;
  });
export const removalResult = idResult.extend({ state: z.enum(['DELETE_PENDING', 'DELETED']) });
export const attachmentsEndpoint = '/api/attachments';

export async function evidenceRequest<T extends z.ZodType>(
  path: string,
  method: 'POST' | 'DELETE',
  schema: T,
  body?: object,
  signal?: AbortSignal,
) {
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
    ...(body
      ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  });
  const result = parseResult(await response.json(), schema);
  return !response.ok && result.ok ? parseResult(null, schema) : result;
}

export async function downloadEvidence(
  path: string,
  file: { name: string; type: string; size: number },
  signal: AbortSignal,
) {
  const metadata = validateEvidenceFileMetadata(file);
  if (!metadata.ok) throw new Error('INVALID_EVIDENCE_METADATA');

  const response = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
  });
  if (!response.ok || response.headers.get('content-type') !== 'application/octet-stream') {
    void response.body?.cancel().catch(() => {});
    if (response.status === 401) return 'Entre novamente para baixar o comprovante.';
    if (response.status === 403) return 'Confirme seu acesso para baixar o comprovante.';
    if (response.status === 404) return 'Comprovante ou autorização indisponível.';
    throw new Error('INVALID_EVIDENCE_RESPONSE');
  }

  signal.throwIfAborted();
  if (!response.body) throw new Error('INVALID_EVIDENCE_RESPONSE');
  const bytes = new ArrayBuffer(metadata.sizeBytes);
  const view = new Uint8Array(bytes);
  const reader = response.body.getReader();
  function cancel() {
    void reader.cancel().catch(() => {});
  }
  signal.addEventListener('abort', cancel, { once: true });
  let received = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) break;
      if (chunk.value.byteLength > bytes.byteLength - received)
        throw new Error('INVALID_EVIDENCE_SIZE');
      view.set(chunk.value, received);
      received += chunk.value.byteLength;
    }
    if (received !== bytes.byteLength) throw new Error('INVALID_EVIDENCE_SIZE');
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }

  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.rel = 'noreferrer';
  link.download = metadata.fileName;
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
  return '';
}
