import { z } from 'zod';
import { exportDatasets, exportPageSchema, exportRequestSchema } from '@/domain/financial-export';
import { env } from '@/lib/env/server';
import { requireAccess } from '@/server/auth/access';
import { parseResult } from '@/server/commands/result';
import { boundedJson } from '@/server/pluggy/sync';

function json(value: unknown, status: number) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

function failure(status: number, code: string, message: string) {
  return json({ ok: false, code, message, correlationId: crypto.randomUUID() }, status);
}

export async function POST(request: Request): Promise<Response> {
  if (request.headers.get('origin') !== new URL(env.APP_BASE_URL).origin)
    return failure(403, 'FORBIDDEN', 'Origem da solicitação não autorizada.');

  const unavailable = () => failure(503, 'PROVIDER_UNAVAILABLE', 'Tente exportar novamente.');
  try {
    const { client, membership } = await requireAccess();
    if (
      !membership.shared_policy_accepted_at ||
      membership.accepted_policy_version !== membership.shared_policy_version
    )
      return failure(403, 'FORBIDDEN', 'Conclua o aceite de compartilhamento.');

    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
    const { filters, cursor } = exportRequestSchema.parse(await boundedJson(request, signal));
    const response = await client
      .rpc('read_financial_export', { p_filters: filters, p_cursor: cursor })
      .abortSignal(signal);
    const result = parseResult(response.error ? null : response.data, exportPageSchema);
    if (result.ok) {
      const { columns } = exportDatasets[filters.dataset];
      return result.data.rows.every((row) => row.length === columns.length)
        ? json(result, 200)
        : unavailable();
    }
    switch (result.code) {
      case 'FORBIDDEN':
      case 'MFA_REQUIRED':
        return failure(403, result.code, 'Confirme seu acesso para exportar.');
      case 'VALIDATION_ERROR':
        return failure(400, result.code, 'Revise os filtros e tente novamente.');
      case 'VERSION_CONFLICT':
        return failure(409, result.code, 'Os dados mudaram. Inicie uma nova exportação.');
      default:
        return unavailable();
    }
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    if (code === 'AUTH_REQUIRED') return failure(401, code, 'Entre novamente para exportar.');
    if (code === 'MFA_REQUIRED' || code === 'FORBIDDEN')
      return failure(403, code, 'Confirme seu acesso para exportar.');
    if (code === 'PAYLOAD_TOO_LARGE')
      return failure(413, 'VALIDATION_ERROR', 'Solicitação muito grande.');
    if (code === 'UNSUPPORTED_MEDIA_TYPE')
      return failure(415, 'VALIDATION_ERROR', 'Envie os filtros no formato JSON.');
    if (code === 'INVALID_PAYLOAD' || error instanceof z.ZodError)
      return failure(400, 'VALIDATION_ERROR', 'Revise os filtros e tente novamente.');
    return unavailable();
  }
}
