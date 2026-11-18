import { z } from 'zod';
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
export const downloadResult = z.object({ url: z.string() });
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

export function startEvidenceDownload(path: string, suppliedUrl: string) {
  const url = new URL(suppliedUrl, window.location.origin);
  const token = url.searchParams.get('token');
  if (
    url.origin !== window.location.origin ||
    url.pathname !== path ||
    url.username ||
    url.password ||
    url.hash ||
    url.searchParams.size !== 1 ||
    !token ||
    !/^[A-Za-z0-9_.-]{1,256}$/.test(token)
  )
    return false;
  const link = document.createElement('a');
  link.href = url.href;
  link.rel = 'noreferrer';
  link.download = '';
  link.click();
  return true;
}
