import { requireAccess } from '@/server/auth/access';
import { readTransactionReview } from '@/server/transaction-review';
import { parseReviewFilters, reviewPageSize } from '@/domain/transaction-review';

const queryKeys = new Set([
  'periodo',
  'pagina',
  'busca',
  'conta',
  'origem',
  'bancario',
  'revisao',
  'responsabilidade',
]);
const json = (body: unknown, status: number) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

export async function GET(request: Request): Promise<Response> {
  try {
    const { client, membership } = await requireAccess();
    if (
      !membership.shared_policy_accepted_at ||
      membership.accepted_policy_version !== membership.shared_policy_version
    )
      return json(
        { ok: false, code: 'FORBIDDEN', message: 'Conclua o aceite de compartilhamento.' },
        403,
      );
    const search = new URL(request.url).searchParams;
    const invalid = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise os filtros e a página solicitada.',
    };
    for (const key of search.keys())
      if (!queryKeys.has(key) || search.getAll(key).length !== 1) return json(invalid, 400);
    const currentPeriod = new Intl.DateTimeFormat('sv-SE', {
      year: 'numeric',
      month: '2-digit',
      timeZone: 'America/Fortaleza',
    }).format(new Date());
    const parsed = parseReviewFilters(Object.fromEntries(search), currentPeriod);
    if (!parsed.success) return json(invalid, 400);
    const result = await readTransactionReview(client, membership.household_id, parsed.data);
    return result
      ? json({ ok: true, ...result, page: parsed.data.page, pageSize: reviewPageSize }, 200)
      : json(
          { ok: false, code: 'PROVIDER_UNAVAILABLE', message: 'Tente consultar novamente.' },
          503,
        );
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    if (code === 'AUTH_REQUIRED')
      return json({ ok: false, code, message: 'Entre novamente para consultar.' }, 401);
    if (code === 'MFA_REQUIRED' || code === 'FORBIDDEN')
      return json({ ok: false, code, message: 'Confirme seu acesso antes de consultar.' }, 403);
    return json(
      { ok: false, code: 'PROVIDER_UNAVAILABLE', message: 'Tente consultar novamente.' },
      503,
    );
  }
}
