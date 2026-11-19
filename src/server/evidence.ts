import 'server-only';

import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  MAX_EVIDENCE_FILE_BYTES,
  validateEvidenceFile,
  validateEvidenceFileMetadata,
} from '@/domain/evidence-files';
import { env } from '@/lib/env/server';
import { requireAccess } from '@/server/auth/access';
import { parseResult, type CommandResult } from '@/server/commands/result';
import { createServiceClient } from '@/server/db/service';
import { boundedJson } from '@/server/pluggy/sync';

const bucket = 'financial-evidence';
const privateHeaders = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
const idSchema = z.uuid().transform((value) => value.toLowerCase());
const version = z.number().int().positive();
const idResult = z.object({ id: idSchema });
const versioned = { version, key: idSchema };
const confirmation = z.strictObject(versioned);
const deletion = z.strictObject({
  ...versioned,
  confirmed: z.literal(true),
  reason: z.string().trim().min(3).max(500),
});
const mimeType = z.enum(['application/pdf', 'image/jpeg', 'image/png']);
const state = z.enum(['PENDING', 'ACTIVE', 'DELETE_PENDING', 'DELETED']);
const formatToken = z.string().regex(/^[0-9]{10,12}\.[0-9a-f]{64}$/);
const reservation = z.strictObject({
  target: z.strictObject({
    kind: z.enum(['OBLIGATION', 'PAYMENT', 'JUSTIFICATION']),
    id: idSchema,
  }),
  name: z.string().max(255),
  type: z.string().max(32),
  size: z.number().int(),
  key: idSchema,
});
const reserved = idResult.extend({
  version: version.optional(),
  path: z.string(),
  mimeType,
  uploadAllowed: z.boolean(),
});
const objectMetadata = idResult.extend({
  path: z.string(),
  fileName: z.string(),
  mimeType,
  sizeBytes: z.number().int().min(1).max(MAX_EVIDENCE_FILE_BYTES),
  state,
});
const confirmed = objectMetadata.extend({
  version: version.optional(),
  sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
});
const removal = idResult.extend({
  version: version.optional(),
  path: z.string().nullable().optional(),
  state: z.enum(['DELETE_PENDING', 'DELETED']),
  removalReady: z.boolean(),
});
const storedInfo = z.object({
  size: z.number(),
  contentType: z.string().optional(),
  mimetype: z.string().optional(),
  contentEncoding: z.string().nullable().optional(),
});

type Session = Awaited<ReturnType<typeof requireAccess>>;
type FailureCode = Extract<CommandResult<unknown>, { ok: false }>['code'];

function json(value: unknown, status: number) {
  return Response.json(value, { status, headers: privateHeaders });
}

function failure(
  status: number,
  code: FailureCode,
  message: string,
  correlationId = crypto.randomUUID(),
) {
  return json({ ok: false, code, message, correlationId }, status);
}

function unavailable() {
  return failure(
    503,
    'PROVIDER_UNAVAILABLE',
    'O serviço de comprovantes está indisponível. Tente novamente.',
  );
}

function notFound(correlationId?: string) {
  return failure(
    404,
    'FORBIDDEN',
    'Comprovante, vínculo ou autorização indisponível.',
    correlationId,
  );
}

function conflict(
  message = 'O comprovante mudou ou sua autorização expirou. Atualize e tente novamente.',
) {
  return failure(409, 'VERSION_CONFLICT', message);
}

function invalidFile() {
  return failure(
    422,
    'VALIDATION_ERROR',
    'O arquivo enviado difere da reserva ou está incompleto. Selecione outro comprovante.',
  );
}

function commandResponse(result: CommandResult<unknown>) {
  if (result.ok) return json(result, 200);
  switch (result.code) {
    case 'FORBIDDEN':
      return notFound(result.correlationId);
    case 'AUTH_REQUIRED':
      return json(result, 401);
    case 'MFA_REQUIRED':
      return json(result, 403);
    case 'VALIDATION_ERROR':
      return json(result, 400);
    case 'VERSION_CONFLICT':
    case 'IDEMPOTENCY_CONFLICT':
    case 'CONSENT_EXPIRED':
    case 'QUOTA_BLOCKED':
      return json(result, 409);
    default:
      return json(result, 503);
  }
}

async function fromRpc<T extends z.ZodType>(
  pending: PromiseLike<{ error: unknown; data: unknown }>,
  schema: T,
) {
  const response = await pending;
  return parseResult(response.error ? null : response.data, schema);
}

async function withAccess(
  request: Request,
  operation: (session: Session, signal: AbortSignal) => Promise<Response>,
) {
  if (request.headers.get('origin') !== new URL(env.APP_BASE_URL).origin)
    return failure(403, 'FORBIDDEN', 'Origem da solicitação não autorizada.');
  try {
    const session = await requireAccess();
    const member = session.membership;
    if (
      !member.shared_policy_accepted_at ||
      member.accepted_policy_version !== member.shared_policy_version
    )
      return failure(403, 'FORBIDDEN', 'Conclua o aceite de compartilhamento.');
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)]);
    return await operation(session, signal);
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    if (code === 'AUTH_REQUIRED')
      return failure(401, code, 'Entre novamente para acessar comprovantes.');
    if (code === 'MFA_REQUIRED' || code === 'FORBIDDEN')
      return failure(403, code, 'Confirme seu acesso para utilizar comprovantes.');
    if (code === 'PAYLOAD_TOO_LARGE')
      return failure(413, 'VALIDATION_ERROR', 'Solicitação muito grande.');
    if (code === 'UNSUPPORTED_MEDIA_TYPE')
      return failure(415, 'VALIDATION_ERROR', 'Envie apenas os dados JSON da solicitação.');
    if (code === 'INVALID_PAYLOAD' || error instanceof z.ZodError)
      return failure(400, 'VALIDATION_ERROR', 'Revise os dados do comprovante.');
    return unavailable();
  }
}

function objectPath(householdId: string | null, id: string, path: string) {
  return householdId !== null && path === householdId + '/' + id;
}

function isMissingObject(error: unknown) {
  if (typeof error !== 'object' || error === null) return false;
  if ('code' in error && error.code)
    return error.code === 'NoSuchKey' || error.code === 'ObjectNotFound';
  return 'status' in error && error.status === 404;
}

function matchesStoredObject(value: unknown, object: z.infer<typeof objectMetadata>) {
  const actual = storedInfo.safeParse(value);
  return (
    actual.success &&
    (actual.data.contentType ?? actual.data.mimetype) === object.mimeType &&
    actual.data.size === object.sizeBytes &&
    !actual.data.contentEncoding
  );
}
async function readBounded(stream: ReadableStream<Uint8Array>, size: number) {
  const bytes = new Uint8Array(size);
  const reader = stream.getReader();
  let offset = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return offset === size ? bytes : null;
      if (offset + chunk.value.byteLength > size) return null;
      bytes.set(chunk.value, offset);
      offset += chunk.value.byteLength;
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function prepareFinancialEvidence(request: Request) {
  return withAccess(request, async ({ client, membership }, signal) => {
    const { key, target, name, size, type } = reservation.parse(await boundedJson(request, signal));
    const metadata = validateEvidenceFileMetadata({ name, size, type });
    if (!metadata.ok)
      return failure(400, 'VALIDATION_ERROR', 'Selecione um PDF, JPEG ou PNG válido de até 5 MiB.');

    const result = await fromRpc(
      client
        .rpc('reserve_financial_evidence', {
          p_payload: { target, name, size, type: metadata.mimeType },
          p_key: key,
        })
        .abortSignal(signal),
      reserved,
    );
    if (!result.ok) return commandResponse(result);
    const { id, path, uploadAllowed } = result.data;
    if (
      !objectPath(membership.household_id, id, path) ||
      result.data.mimeType !== metadata.mimeType
    )
      return unavailable();

    let uploadToken: string | null = null;
    if (uploadAllowed) {
      const upload = await createServiceClient()
        .storage.from(bucket)
        .createSignedUploadUrl(path, { upsert: false });
      if (upload.error || upload.data?.path !== path || !upload.data.token) return unavailable();
      uploadToken = upload.data.token;
    }
    return json(
      {
        ...result,
        data: {
          id,
          version: result.version,
          path,
          mimeType: metadata.mimeType,
          uploadToken,
        },
      },
      200,
    );
  });
}

export function confirmFinancialEvidence(request: Request, rawId: string) {
  return withAccess(request, async ({ client, claims, membership }, signal) => {
    const id = idSchema.parse(rawId);
    const input = confirmation.parse(await boundedJson(request, signal));
    const authorized = await fromRpc(
      client
        .rpc('authorize_financial_evidence', { p_id: id, p_purpose: 'CONFIRM' })
        .abortSignal(signal),
      confirmed,
    );
    if (!authorized.ok) return commandResponse(authorized);
    const object = authorized.data;
    if (object.id !== id || !objectPath(membership.household_id, id, object.path))
      return unavailable();
    const isReplay =
      object.state === 'ACTIVE' &&
      authorized.version === input.version + 1 &&
      object.sha256 !== null;
    if (!isReplay && (object.state !== 'PENDING' || authorized.version !== input.version))
      return conflict();

    const service = createServiceClient();
    let sha256 = object.sha256;
    if (!isReplay) {
      const storage = service.storage.from(bucket);
      const info = await storage.info(object.path);
      if (info.error)
        return isMissingObject(info.error)
          ? conflict('O arquivo ainda não chegou. Conclua o envio e tente confirmar novamente.')
          : unavailable();
      if (!matchesStoredObject(info.data, object)) return invalidFile();

      const downloaded = await storage
        .download(object.path, {}, { cache: 'no-store', signal })
        .asStream();
      if (downloaded.error || !downloaded.data) return unavailable();
      const bytes = await readBounded(downloaded.data, object.sizeBytes);
      if (
        !bytes ||
        !validateEvidenceFile({
          name: object.fileName,
          type: object.mimeType,
          size: object.sizeBytes,
          bytes,
        }).ok
      )
        return invalidFile();
      sha256 = createHash('sha256').update(bytes).digest('hex');
    }
    if (!sha256 || !membership.user_id) return unavailable();

    const result = await fromRpc(
      service
        .rpc('finalize_financial_evidence', {
          p_id: id,
          p_version: input.version,
          p_sha256: sha256,
          p_actor_user_id: membership.user_id,
          p_session_aal: claims.aal ?? '',
          p_key: input.key,
        })
        .abortSignal(signal),
      idResult,
    );
    if (result.ok && result.data.id !== id) return unavailable();
    return commandResponse(result);
  });
}

export function downloadFinancialEvidence(request: Request, rawId: string) {
  return withAccess(request, async ({ client, membership }, signal) => {
    const id = idSchema.safeParse(rawId);
    if (!id.success || new URL(request.url).search) return notFound();

    const issued = await fromRpc(
      client.rpc('issue_financial_evidence_download', { p_id: id.data }).abortSignal(signal),
      idResult.extend({ token: formatToken }),
    );
    if (!issued.ok) return commandResponse(issued);
    if (issued.data.id !== id.data) return notFound();

    const result = await fromRpc(
      client
        .rpc('consume_financial_evidence_download', {
          p_id: id.data,
          p_token: issued.data.token,
        })
        .abortSignal(signal),
      objectMetadata,
    );
    if (!result.ok) return commandResponse(result);
    const object = result.data;
    if (
      object.state !== 'ACTIVE' ||
      object.id !== id.data ||
      result.version !== issued.version ||
      !objectPath(membership.household_id, id.data, object.path)
    )
      return notFound();
    if (
      !validateEvidenceFileMetadata({
        name: object.fileName,
        type: object.mimeType,
        size: object.sizeBytes,
      }).ok
    )
      return unavailable();

    const storage = createServiceClient(request.signal).storage.from(bucket);
    const info = await storage.info(object.path);
    if (info.error) return isMissingObject(info.error) ? notFound() : unavailable();
    if (!matchesStoredObject(info.data, object)) return unavailable();

    const requested = await storage
      .download(object.path, {}, { cache: 'no-store', signal: request.signal })
      .asStream();
    if (requested.error || !requested.data)
      return isMissingObject(requested.error) ? notFound() : unavailable();

    let remaining = object.sizeBytes;
    const body = requested.data.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          remaining -= chunk.byteLength;
          if (remaining < 0) throw new Error('INVALID_EVIDENCE_SIZE');
          controller.enqueue(chunk);
        },
        flush() {
          if (remaining !== 0) throw new Error('INVALID_EVIDENCE_SIZE');
        },
      }),
      { signal: request.signal },
    );
    const encodedName = encodeURIComponent(object.fileName).replace(
      /['()*]/g,
      (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase(),
    );
    return new Response(body, {
      headers: {
        ...privateHeaders,
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': "attachment; filename*=UTF-8''" + encodedName,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });
}
export async function finishReadyFinancialEvidenceRemoval(
  object: { id: string; path: string; version: number },
  signal: AbortSignal,
) {
  const service = createServiceClient(signal);
  const removed = await service.storage.from(bucket).remove([object.path]);
  if (removed.error && !isMissingObject(removed.error)) return parseResult(null, idResult);
  return fromRpc(
    service
      .rpc('finish_delete_financial_evidence', { p_id: object.id, p_version: object.version })
      .abortSignal(signal),
    idResult,
  );
}

export function deleteFinancialEvidence(request: Request, rawId: string) {
  return withAccess(request, async ({ client, membership }, signal) => {
    const id = idSchema.parse(rawId);
    const input = deletion.parse(await boundedJson(request, signal));
    const result = await fromRpc(
      client
        .rpc('request_delete_financial_evidence', {
          p_id: id,
          p_version: input.version,
          p_key: input.key,
          p_reason: input.reason,
          p_confirmed: input.confirmed,
        })
        .abortSignal(signal),
      removal,
    );
    if (!result.ok) return commandResponse(result);
    if (result.data.id !== id) return unavailable();
    const { state, path, removalReady } = result.data;
    if (state === 'DELETED' || !removalReady)
      return json({ ...result, data: { id, state } }, state === 'DELETED' ? 200 : 202);
    if (!path || !objectPath(membership.household_id, id, path)) return unavailable();

    const removed = await finishReadyFinancialEvidenceRemoval(
      { id, path, version: result.version },
      signal,
    );
    if (!removed.ok) return commandResponse(removed);
    if (removed.data.id !== id) return unavailable();
    return json({ ...removed, data: { id, state: 'DELETED' } }, 200);
  });
}
