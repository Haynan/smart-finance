import {
  corsPreflight,
  errorResponse,
  jsonResponse,
  requireAuthenticatedUser,
  sha256Hex,
} from "../_shared/auth.ts";

interface IncomingRow {
  ordinal: number;
  externalId?: string | null;
  sourceDateRaw?: string;
  dateSemantic?: string;
  civilDate: string;
  description: string;
  originalCents?: string;
  amountCents?: string;
  originalCurrency?: string;
  currency?: string;
  cents?: string | null;
  direction: string;
  status?: string;
  instant?: string | null;
}

async function normalizeFilePayload(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const format = String(body.format ?? "CSV").toUpperCase();
  const rawRows = Array.isArray(body.rows) ? (body.rows as IncomingRow[]) : [];
  const startOrdinal = Number(body.startOrdinal ?? (rawRows[0]?.ordinal ?? 1));
  const totalRows = Number(body.totalRows ?? rawRows.length);
  const currency = String(body.currency ?? "BRL").toUpperCase();
  const options =
    body.options && typeof body.options === "object" && !Array.isArray(body.options)
      ? (body.options as Record<string, unknown>)
      : { delimiter: ";", direction: { mode: "SIGNED" } };

  const defaultMappingHash = await sha256Hex(new TextEncoder().encode(JSON.stringify({ format, options })));
  const mappingHash =
    typeof body.mappingHash === "string" && /^[a-f0-9]{64}$/.test(body.mappingHash)
      ? body.mappingHash
      : defaultMappingHash;

  const normalizedRows = rawRows.map((row, idx) => {
    const rawDir = String(row.direction ?? "OUT").toUpperCase();
    const direction = rawDir === "DEBIT" || rawDir === "OUT" ? "OUT" : "IN";
    const rowCurrency = String(row.originalCurrency ?? row.currency ?? currency).toUpperCase();
    const absStr = String(row.cents ?? row.amountCents ?? "0").replace(/^-/, "");
    const signedOriginal =
      typeof row.originalCents === "string"
        ? row.originalCents
        : direction === "OUT"
          ? `-${absStr}`
          : absStr;
    return {
      ordinal: Number(row.ordinal ?? startOrdinal + idx),
      externalId: format === "CSV" ? null : (row.externalId ?? null),
      sourceDateRaw: String(row.sourceDateRaw ?? row.civilDate),
      dateSemantic: String(row.dateSemantic ?? "CIVIL"),
      civilDate: String(row.civilDate),
      description: String(row.description ?? "").trim(),
      originalCents: signedOriginal,
      originalCurrency: rowCurrency,
      cents: rowCurrency === "BRL" ? absStr : null,
      direction,
      status: String(row.status ?? "POSTED"),
      instant: row.instant ?? null,
    };
  });

  return {
    accountId: body.accountId,
    accountVersion: Number(body.accountVersion ?? 1),
    format,
    fileHash: body.fileHash,
    mappingHash,
    fileBytes: Number(body.fileBytes ?? 0),
    totalRows,
    startOrdinal,
    currency,
    sourceAccountReference: body.sourceAccountReference ?? null,
    sourceAccountType: format === "CSV" ? null : (body.sourceAccountType ?? null),
    options,
    rows: normalizedRows,
  };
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

  const action = String(body.action ?? "").toUpperCase();

  if (action === "PREVIEW") {
    const payload = await normalizeFilePayload(body);
    const { data, error } = await auth.serviceClient.rpc("preview_file_import_batch", {
      p_actor_user_id: auth.user.id,
      p_session_aal: "aal1",
      p_payload: payload,
    });
    if (error) {
      console.error("[import-gateway] preview_file_import_batch error:", error.message);
      return errorResponse("PROVIDER_UNAVAILABLE", "Não foi possível processar a importação do extrato.", 500);
    }
    // Para lote novo (batch === null), commit_file_import_batch exige p_version = 0
    if (data && typeof data === "object" && data.ok === true && data.data && data.data.batch === null) {
      return jsonResponse({ ...data, version: 0 });
    }
    return jsonResponse(data);
  }

  if (action === "COMMIT") {
    const payload =
      body.payload && typeof body.payload === "object"
        ? await normalizeFilePayload(body.payload as Record<string, unknown>)
        : await normalizeFilePayload(body);
    const rawApproved = (body.approved && typeof body.approved === "object"
      ? body.approved
      : {}) as Record<string, unknown>;
    const approvedObj =
      rawApproved.approval && typeof rawApproved.approval === "object"
        ? rawApproved.approval
        : rawApproved;
    const batchObj = rawApproved.batch as Record<string, unknown> | null | undefined;
    const resolvedVersion =
      batchObj === null
        ? 0
        : typeof batchObj?.version === "number"
          ? batchObj.version
          : Number(body.version ?? 0);
    const { data, error } = await auth.serviceClient.rpc("commit_file_import_batch", {
      p_actor_user_id: auth.user.id,
      p_session_aal: "aal1",
      p_payload: payload,
      p_approved: approvedObj,
      p_version: resolvedVersion,
      p_key: body.key,
      p_reason: String(body.reason ?? ""),
    });
    if (error) {
      console.error("[import-gateway] preview_file_import_batch error:", error.message);
      return errorResponse("PROVIDER_UNAVAILABLE", "Não foi possível processar a importação do extrato.", 500);
    }
    return jsonResponse(data);
  }

  if (action === "PREVIEW_UNDO") {
    const { data, error } = await auth.serviceClient.rpc("preview_undo_file_import", {
      p_actor_user_id: auth.user.id,
      p_session_aal: "aal1",
      p_batch_id: body.batchId,
    });
    if (error) {
      console.error("[import-gateway] preview_file_import_batch error:", error.message);
      return errorResponse("PROVIDER_UNAVAILABLE", "Não foi possível processar a importação do extrato.", 500);
    }
    return jsonResponse(data);
  }

  if (action === "UNDO") {
    const rawApproved = (body.approved && typeof body.approved === "object"
      ? body.approved
      : {}) as Record<string, unknown>;
    const approvedObj =
      rawApproved.approval && typeof rawApproved.approval === "object"
        ? rawApproved.approval
        : rawApproved;
    const { data, error } = await auth.serviceClient.rpc("undo_file_import", {
      p_actor_user_id: auth.user.id,
      p_session_aal: "aal1",
      p_batch_id: body.batchId,
      p_approved: approvedObj,
      p_version: Number(body.version ?? 1),
      p_key: body.key,
      p_reason: String(body.reason ?? ""),
    });
    if (error) {
      console.error("[import-gateway] preview_file_import_batch error:", error.message);
      return errorResponse("PROVIDER_UNAVAILABLE", "Não foi possível processar a importação do extrato.", 500);
    }
    return jsonResponse(data);
  }

  return errorResponse("VALIDATION_ERROR", `Ação desconhecida: ${action}`, 400);
});
