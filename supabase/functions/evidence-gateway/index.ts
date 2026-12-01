import {
  corsPreflight,
  errorResponse,
  jsonResponse,
  requireAuthenticatedUser,
  sha256Hex,
} from "../_shared/auth.ts";

const BUCKET = "financial-evidence";
const MAX_BYTES = 5 * 1024 * 1024;

function detectMagicMime(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46
  ) {
    return "application/pdf";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  return null;
}

function rewritePublicUrl(signedUrl: string): string {
  const envPublic = Deno.env.get("SUPABASE_PUBLIC_URL")?.replace(/\/$/, "");
  try {
    const parsed = signedUrl.startsWith("/")
      ? new URL(signedUrl, "http://placeholder.local")
      : new URL(signedUrl);
    if (parsed.protocol === "https:") {
      return signedUrl;
    }
    if (envPublic && envPublic.startsWith("https://")) {
      return `${envPublic}${parsed.pathname}${parsed.search}`;
    }
    // Em HTTP local (Docker/Emulador/LAN), devolve caminho relativo para o cliente resolver contra o próprio baseUrl
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return signedUrl;
  }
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

  if (action === "PREPARE") {
    const { data: reserveRes, error } = await auth.userClient.rpc("reserve_financial_evidence", {
      p_payload: {
        target: body.target,
        name: body.name,
        type: body.type,
        size: body.size,
      },
      p_key: body.key,
    });
    if (error) {
      console.error("[evidence-gateway] reserve_financial_evidence error:", error.message);
      return errorResponse("PROVIDER_UNAVAILABLE", "Não foi possível reservar o comprovante.", 500);
    }
    if (!reserveRes?.ok) return jsonResponse(reserveRes);

    const path = String(reserveRes.data?.path ?? "");
    const uploadAllowed = reserveRes.data?.uploadAllowed === true;

    // Nunca emite URL assinada com upsert se a reserva não permitir upload (ex.: já ACTIVE ou expirada)
    if (!uploadAllowed || !path) {
      return jsonResponse({
        ...reserveRes,
        data: {
          ...reserveRes.data,
          storagePath: path,
          uploadUrl: null,
          uploadToken: null,
        },
      });
    }

    const { data: signed, error: signErr } = await auth.serviceClient.storage
      .from(BUCKET)
      .createSignedUploadUrl(path, { upsert: true });

    if (signErr || !signed?.signedUrl) {
      console.error("[evidence-gateway] createSignedUploadUrl error:", signErr?.message);
      return errorResponse("PROVIDER_UNAVAILABLE", "Não foi possível gerar o endereço de envio.", 500);
    }

    return jsonResponse({
      ...reserveRes,
      data: {
        ...reserveRes.data,
        storagePath: path,
        uploadUrl: rewritePublicUrl(signed.signedUrl),
        uploadToken: signed.token,
      },
    });
  }

  if (action === "CONFIRM") {
    const evidenceId = String(body.id ?? "");
    const expectedVersion = Number(body.version ?? 1);
    const expectedSha = typeof body.sha256 === "string" ? body.sha256.toLowerCase() : null;
    if (!evidenceId) {
      return errorResponse("VALIDATION_ERROR", "Informe o id do comprovante.", 400);
    }

    // Autoriza estritamente via banco com JWT do usuário — ignora qualquer storagePath enviado pelo cliente
    const { data: authRes, error: authErr } = await auth.userClient.rpc("authorize_financial_evidence", {
      p_id: evidenceId,
      p_purpose: "CONFIRM",
    });
    if (authErr) {
      console.error("[evidence-gateway] authorize_financial_evidence error:", authErr.message);
      return errorResponse("PROVIDER_UNAVAILABLE", "Não foi possível validar a autorização do comprovante.", 500);
    }
    if (!authRes?.ok) {
      const status = authRes?.code === "FORBIDDEN" ? 403 : 400;
      return jsonResponse(authRes, status);
    }

    const dbPath = String(authRes.data?.path ?? "");
    const expectedMime = String(authRes.data?.mimeType ?? "");
    const expectedSize = Number(authRes.data?.sizeBytes ?? 0);
    const state = String(authRes.data?.state ?? "");
    const activeSha = typeof authRes.data?.sha256 === "string" ? authRes.data.sha256 : null;

    if (!dbPath || !expectedMime || expectedSize <= 0) {
      return errorResponse("VALIDATION_ERROR", "Reserva do comprovante inválida.", 400);
    }

    // Para comprovante já ACTIVE, nunca apaga o objeto no Storage; apenas valida via finalize idempotente
    let shaToFinalize: string;
    if (state === "ACTIVE") {
      if (!activeSha || (expectedSha && expectedSha !== activeSha)) {
        return errorResponse("VERSION_CONFLICT", "O comprovante confirmado diverge da reserva.", 409);
      }
      shaToFinalize = activeSha;
    } else {
      const { data: blob, error: dlErr } = await auth.serviceClient.storage.from(BUCKET).download(dbPath);
      if (dlErr || !blob) {
        return errorResponse("VERSION_CONFLICT", "Arquivo não encontrado no armazenamento privado.", 400);
      }

      const bytes = new Uint8Array(await blob.arrayBuffer());
      const detectedMime = detectMagicMime(bytes);
      if (
        bytes.length === 0 ||
        bytes.length > MAX_BYTES ||
        bytes.length !== expectedSize ||
        !detectedMime ||
        detectedMime !== expectedMime
      ) {
        await auth.serviceClient.storage.from(BUCKET).remove([dbPath]);
        return errorResponse(
          "VALIDATION_ERROR",
          "Arquivo rejeitado no servidor: tipo real (magic bytes) ou tamanho diverge da reserva.",
          400,
        );
      }

      const serverSha = await sha256Hex(bytes);
      if (expectedSha && expectedSha !== serverSha) {
        await auth.serviceClient.storage.from(BUCKET).remove([dbPath]);
        return errorResponse("VALIDATION_ERROR", "SHA-256 do arquivo enviado diverge da validação.", 400);
      }
      shaToFinalize = serverSha;
    }

    const { data: finalRes, error: finErr } = await auth.serviceClient.rpc("finalize_financial_evidence", {
      p_id: evidenceId,
      p_version: expectedVersion,
      p_sha256: shaToFinalize,
      p_actor_user_id: auth.user.id,
      p_session_aal: "aal1",
      p_key: body.key,
    });
    if (finErr) {
      console.error("[evidence-gateway] finalize_financial_evidence error:", finErr.message);
      return errorResponse("PROVIDER_UNAVAILABLE", "Não foi possível finalizar o comprovante.", 500);
    }
    return jsonResponse(finalRes);
  }

  if (action === "DOWNLOAD_TICKET") {
    const evidenceId = String(body.id ?? "");
    if (!evidenceId) return errorResponse("VALIDATION_ERROR", "Informe o id do comprovante.", 400);

    const { data: issueRes, error: issueErr } = await auth.userClient.rpc("issue_financial_evidence_download", {
      p_id: evidenceId,
    });
    if (issueErr) {
      console.error("[evidence-gateway] issue_financial_evidence_download error:", issueErr.message);
      return errorResponse("PROVIDER_UNAVAILABLE", "Não foi possível emitir o ticket de download.", 500);
    }
    if (!issueRes?.ok) return jsonResponse(issueRes, 403);

    const token = String(issueRes.data?.token ?? "");
    const { data: consumeRes, error: consumeErr } = await auth.userClient.rpc("consume_financial_evidence_download", {
      p_id: evidenceId,
      p_token: token,
    });
    if (consumeErr) {
      console.error("[evidence-gateway] consume_financial_evidence_download error:", consumeErr.message);
      return errorResponse("PROVIDER_UNAVAILABLE", "Não foi possível validar o ticket de download.", 500);
    }
    if (!consumeRes?.ok) return jsonResponse(consumeRes, 403);

    const storagePath = String(consumeRes.data?.path ?? "");
    const mimeType = String(consumeRes.data?.mimeType ?? "application/octet-stream");
    const { data: blob, error: dlErr } = await auth.serviceClient.storage.from(BUCKET).download(storagePath);
    if (dlErr || !blob) {
      console.error("[evidence-gateway] storage download error:", dlErr?.message);
      return errorResponse("PROVIDER_UNAVAILABLE", "Não foi possível ler o comprovante.", 500);
    }
    return new Response(await blob.arrayBuffer(), {
      status: 200,
      headers: {
        "Content-Type": mimeType,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  if (action === "DELETE") {
    const { data: delRes, error: delErr } = await auth.userClient.rpc("request_delete_financial_evidence", {
      p_id: body.id,
      p_version: Number(body.version ?? 1),
      p_key: body.key,
      p_reason: String(body.reason ?? ""),
      p_confirmed: body.confirmed === true,
    });
    if (delErr) {
      console.error("[evidence-gateway] request_delete_financial_evidence error:", delErr.message);
      return errorResponse("PROVIDER_UNAVAILABLE", "Não foi possível solicitar a exclusão do comprovante.", 500);
    }
    if (!delRes?.ok) return jsonResponse(delRes);

    const path = delRes.data?.path;
    if (typeof path === "string" && path.length > 0 && delRes.data?.removalReady === true) {
      await auth.serviceClient.storage.from(BUCKET).remove([path]);
      await auth.serviceClient.rpc("finish_delete_financial_evidence", {
        p_id: body.id,
        p_version: Number(delRes.version ?? 1),
      });
    }
    return jsonResponse(delRes);
  }

  return errorResponse("VALIDATION_ERROR", `Ação desconhecida: ${action}`, 400);
});
