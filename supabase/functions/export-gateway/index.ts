import {
  corsPreflight,
  errorResponse,
  jsonResponse,
  requireAuthenticatedUser,
} from "../_shared/auth.ts";

// Cabeçalhos alinhados exatamente às colunas emitidas por private.financial_export_rows (0048_financial_export.sql)
const DATASET_COLUMNS: Record<string, string[]> = {
  TRANSACTIONS: [
    "ID",
    "Versão",
    "Data",
    "Competência",
    "Descrição",
    "Origem",
    "Status",
    "Direção",
    "Tipo econômico",
    "Valor (centavos)",
    "Moeda",
    "Conta (ID)",
    "Categoria (ID)",
  ],
  OBLIGATIONS: [
    "ID",
    "Versão",
    "Compromisso (ID)",
    "Tipo",
    "Status",
    "Competência",
    "Vencimento",
    "Descrição",
    "Total (centavos)",
    "Pago (centavos)",
    "Em aberto (centavos)",
  ],
  SHARES: [
    "Obrigação (ID)",
    "Versão",
    "Componente (ID)",
    "Posição",
    "Tipo componente",
    "Integrante (ID)",
    "Tipo compromisso",
    "Status",
    "Competência",
    "Vencimento",
    "Descrição",
    "Valor (centavos)",
    "Peso",
  ],
  DEBTS: [
    "ID",
    "Versão",
    "Origem",
    "Status",
    "Status acordo",
    "Descrição",
    "Credor",
    "Primeiro vencimento",
    "Último vencimento",
    "Próximo vencimento",
    "Saldo aberto (centavos)",
    "Parcelas restantes",
  ],
  RECONCILIATIONS: [
    "ID",
    "Versão",
    "Origem",
    "Status",
    "Data lançamento",
    "Data pagamento",
    "Transação (ID)",
    "Fatura (ID)",
    "Transferência (ID)",
    "Valor (centavos)",
    "Aplicado (centavos)",
    "Pendente (centavos)",
  ],
};

function toFirstDayOfMonth(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s.slice(0, 7)}-01`;
  if (/^\d{4}-\d{2}$/.test(s)) return `${s}-01`;
  return s;
}

Deno.serve(async (req: Request) => {
  const preflight = corsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== "POST") return errorResponse("VALIDATION_ERROR", "Método não suportado.", 405);

  const auth = await requireAuthenticatedUser(req);
  if (auth instanceof Response) return auth;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return errorResponse("VALIDATION_ERROR", "JSON inválido.", 400);
  }

  const rawFilters = (body.filters && typeof body.filters === "object" ? body.filters : {}) as Record<string, unknown>;
  const dataset = String(rawFilters.dataset ?? "").toUpperCase();
  const normalizedFilters: Record<string, unknown> = {
    dataset,
    from: toFirstDayOfMonth(rawFilters.from ?? rawFilters.fromMonth),
    to: toFirstDayOfMonth(rawFilters.to ?? rawFilters.toMonth),
  };
  if (rawFilters.origin != null) normalizedFilters.origin = rawFilters.origin;
  if (rawFilters.status != null) normalizedFilters.status = rawFilters.status;

  const { data: reserveRes, error: reserveErr } = await auth.userClient.rpc("reserve_financial_export", {
    p_filters: normalizedFilters,
    p_cursor: body.cursor ?? null,
  });
  if (reserveErr) {
    console.error("[export-gateway] reserve_financial_export error:", reserveErr.message);
    return errorResponse("PROVIDER_UNAVAILABLE", "Não foi possível reservar a exportação.", 500);
  }
  if (!reserveRes?.ok) {
    const status = reserveRes?.code === "RATE_LIMITED" ? 429 : 400;
    return jsonResponse(reserveRes, status);
  }

  const reservationId = reserveRes.data?.reservationId;
  const { data: readRes, error: readErr } = await auth.serviceClient.rpc("read_reserved_financial_export", {
    p_actor_user_id: auth.user.id,
    p_session_aal: "aal1",
    p_reservation_id: reservationId,
  });
  if (readErr) {
    console.error("[export-gateway] read_reserved_financial_export error:", readErr.message);
    return errorResponse("PROVIDER_UNAVAILABLE", "Não foi possível ler os dados da exportação.", 500);
  }
  if (!readRes?.ok) return jsonResponse(readRes, 409);

  const rawData = readRes.data ?? {};
  const rows = Array.isArray(rawData.rows) ? rawData.rows : [];
  const source = rawData.source ?? null;

  return jsonResponse({
    ok: true,
    data: {
      columns: DATASET_COLUMNS[dataset] ?? ["Data", "Descrição", "Valor (centavos)"],
      rows,
      nextCursor: rawData.next ?? null,
      totalRows: typeof source?.total === "number" ? source.total : rows.length,
      sha256: typeof source?.stamp === "string" ? source.stamp : null,
    },
    version: readRes.version ?? 1,
    correlationId: readRes.correlationId ?? crypto.randomUUID(),
  });
});
