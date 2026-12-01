package com.financasdocasal.app.integration

import com.financasdocasal.app.data.remote.SupabaseGateway
import com.financasdocasal.app.data.remote.invokeFunction
import com.financasdocasal.app.data.remote.rpc
import com.financasdocasal.app.data.repository.AuthGateState
import com.financasdocasal.app.data.repository.AuthRepository
import com.financasdocasal.app.data.repository.DebtsRepository
import com.financasdocasal.app.data.repository.HouseholdRepository
import com.financasdocasal.app.data.repository.ReconciliationRepository
import com.financasdocasal.app.data.repository.RecurrencesRepository
import com.financasdocasal.app.data.repository.SettlementReportsRepository
import com.financasdocasal.app.data.repository.TransactionsRepository
import com.financasdocasal.app.domain.importexport.CsvParser
import com.financasdocasal.app.domain.importexport.EvidenceValidator
import com.financasdocasal.app.domain.importexport.ValidatedEvidence
import com.financasdocasal.app.domain.model.CommandErrorCode
import com.financasdocasal.app.domain.model.CommandResult
import com.financasdocasal.app.domain.money.Cents
import com.financasdocasal.app.security.InMemorySessionStorage
import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.http.ContentType
import io.ktor.http.contentType
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.nio.charset.StandardCharsets
import java.time.YearMonth
import java.util.UUID

/**
 * Testes de integração end-to-end contra instância real do Supabase em Docker.
 *
 * Só executa quando `SUPABASE_LIVE_URL` e `SUPABASE_LIVE_ANON_KEY` estão definidos no ambiente.
 * Se `REQUIRE_SUPABASE_LIVE=true` (ex.: job CI `supabase-integration`), falha em vez de pular.
 * Nenhum `service_role` entra no código Kotlin — todo acesso usa JWT `aal1` real + RLS + Edge Functions.
 */
class SupabaseDockerIntegrationTest {

    private fun liveConfigOrSkip(): Pair<String, String> {
        val url = System.getenv("SUPABASE_LIVE_URL")
            ?: System.getProperty("supabase.live.url")
        val anonKey = System.getenv("SUPABASE_LIVE_ANON_KEY")
            ?: System.getProperty("supabase.live.anonKey")
        val required = System.getenv("REQUIRE_SUPABASE_LIVE")?.equals("true", ignoreCase = true) == true
        if (url.isNullOrBlank() || anonKey.isNullOrBlank()) {
            if (required) {
                fail("REQUIRE_SUPABASE_LIVE=true exige SUPABASE_LIVE_URL e SUPABASE_LIVE_ANON_KEY preenchidos.")
            }
            assumeTrue(
                "Defina SUPABASE_LIVE_URL e SUPABASE_LIVE_ANON_KEY para executar a integração real via Docker.",
                false,
            )
        }
        return url!!.trimEnd('/') to anonKey!!.trim()
    }

    private fun createClient(): HttpClient = HttpClient(OkHttp)

    private suspend fun authenticateAndEnsureReady(
        baseUrl: String,
        anonKey: String,
        client: HttpClient,
        email: String,
        password: String,
        displayName: String,
    ): Pair<AuthRepository, SupabaseGateway> {
        val auth = AuthRepository(baseUrl, anonKey, client, InMemorySessionStorage())
        val signIn = auth.signInWithEmail(email, password)
        assertTrue("Login real falhou para $email: $signIn", signIn is CommandResult.Ok)

        val gateway = SupabaseGateway(
            baseUrl = baseUrl,
            publishableKey = anonKey,
            httpClient = client,
            accessTokenProvider = { auth.currentAccessToken() },
            onAuthRequired = { auth.signOut() },
        )

        if (auth.sessionState.value.gate == AuthGateState.ONBOARDING_REQUIRED) {
            val householdRepo = HouseholdRepository(gateway)
            val acceptRes = householdRepo.acceptSharedPolicy(auth.sessionState.value.membershipVersion)
            assertTrue("accept_shared_policy falhou para $email: $acceptRes", acceptRes is CommandResult.Ok)
            val onboardRes = householdRepo.saveOnboarding(
                householdName = displayName,
                cutoff = "2026-11-01",
                step = "ready",
                version = 0,
            )
            assertTrue("save_onboarding falhou para $email: $onboardRes", onboardRes is CommandResult.Ok)
            assertTrue("refreshMembershipGate falhou para $email", auth.refreshMembershipGate())
        }

        assertEquals(AuthGateState.READY, auth.sessionState.value.gate)
        assertTrue(auth.sessionState.value.policyAccepted)
        return auth to gateway
    }

    @Test
    fun fullEndToEndFlowAgainstLocalDockerSupabase() = runTest {
        val (baseUrl, anonKey) = liveConfigOrSkip()
        val client = createClient()
        try {
            val runTag = UUID.randomUUID().toString().take(8)
            val period = YearMonth.of(2026, 11)

            // 0. Guardas de borda: cadastro público bloqueado no GoTrue + 401 sem JWT nas 3 Edge Functions
            val signupRes = client.post("$baseUrl/auth/v1/signup") {
                header("apikey", anonKey)
                contentType(ContentType.Application.Json)
                setBody("""{"email":"intruso-$runTag@example.test","password":"synthetic-local-only"}""")
            }
            assertTrue(
                "Cadastro público /auth/v1/signup deve ser bloqueado (HTTP 4xx), recebido ${signupRes.status.value}",
                signupRes.status.value in 400..499,
            )

            val anonGateway = SupabaseGateway(
                baseUrl = baseUrl,
                publishableKey = anonKey,
                httpClient = client,
                accessTokenProvider = { null },
            )
            for (fn in listOf("import-gateway", "evidence-gateway", "export-gateway")) {
                val noAuth = anonGateway.invokeFunction<JsonObject>(fn, buildJsonObject {})
                assertTrue(
                    "Edge Function $fn deve exigir JWT (AUTH_REQUIRED): $noAuth",
                    noAuth is CommandResult.Failure && noAuth.code == CommandErrorCode.AUTH_REQUIRED,
                )
            }

            // 1. Login real a@example.test (aal1, sem MFA TOTP) -> onboarding -> READY
            val (authA, gatewayA) = authenticateAndEnsureReady(
                baseUrl = baseUrl,
                anonKey = anonKey,
                client = client,
                email = "a@example.test",
                password = "synthetic-local-only",
                displayName = "Integrante A",
            )
            val memberAId = authA.sessionState.value.memberId
            assertNotNull("memberId da família A deve estar preenchido", memberAId)
            assertEquals("11111111-1111-4111-8111-111111111111", authA.sessionState.value.householdId)

            val householdRepo = HouseholdRepository(gatewayA)
            val txRepo = TransactionsRepository(gatewayA)
            val reconRepo = ReconciliationRepository(gatewayA)
            val recurrencesRepo = RecurrencesRepository(gatewayA)
            val debtsRepo = DebtsRepository(gatewayA)
            val reportsRepo = SettlementReportsRepository(gatewayA)

            // 2. Cadastros reais: conta individual + conta conjunta (ownerId: null) + categoria + renda
            val accIndName = "Conta Individual $runTag"
            val accIndRes = householdRepo.createManualAccount(
                name = accIndName,
                type = "BANK",
                ownership = "INDIVIDUAL",
                ownerId = memberAId,
                balanceCents = null,
                reason = "Criação de conta individual sintética no teste live",
            )
            assertTrue("createManualAccount individual falhou: $accIndRes", accIndRes is CommandResult.Ok)
            val accountIndId = (accIndRes as CommandResult.Ok).data["id"]?.jsonPrimitive?.contentOrNull
            assertNotNull("ID da conta individual ausente", accountIndId)

            val accJointName = "Conta Conjunta $runTag"
            val accJointRes = householdRepo.createManualAccount(
                name = accJointName,
                type = "BANK",
                ownership = "JOINT",
                ownerId = null,
                balanceCents = null,
                reason = "Criação de conta conjunta sintética no teste live",
            )
            assertTrue("createManualAccount conjunta falhou: $accJointRes", accJointRes is CommandResult.Ok)

            val accountsRes = householdRepo.listAccounts()
            assertTrue("listAccounts falhou: $accountsRes", accountsRes is CommandResult.Ok)
            val accounts = (accountsRes as CommandResult.Ok).data
            assertTrue("Conta individual deve constar em accounts_read", accounts.any { it.id == accountIndId })
            assertTrue("Conta conjunta deve constar em accounts_read", accounts.any { it.name == accJointName })

            val catName = "Mercado Live $runTag"
            val catRes = householdRepo.createCategory(
                name = catName,
                kind = "CONSUMPTION",
                reason = "Criação de categoria sintética no teste live",
            )
            assertTrue("createCategory falhou: $catRes", catRes is CommandResult.Ok)
            val categoryId = (catRes as CommandResult.Ok).data["id"]?.jsonPrimitive?.contentOrNull
            assertNotNull("ID da categoria ausente", categoryId)

            val catsRes = householdRepo.listCategories()
            assertTrue("listCategories falhou: $catsRes", catsRes is CommandResult.Ok)
            assertTrue((catsRes as CommandResult.Ok).data.any { it.id == categoryId })

            val existingIncomes = (householdRepo.listIncomes(period) as? CommandResult.Ok)?.data.orEmpty()
            val memberAIncomeVersion = existingIncomes.firstOrNull { it.memberId == memberAId }?.version ?: 0
            val incomeRes = householdRepo.setIncomePeriod(
                memberId = memberAId!!,
                period = period,
                cents = Cents(750_000L),
                confirmed = true,
                version = memberAIncomeVersion,
                reason = "Renda sintética confirmada no teste live",
            )
            assertTrue("setIncomePeriod falhou: $incomeRes", incomeRes is CommandResult.Ok)

            val incomesAfter = householdRepo.listIncomes(period)
            assertTrue("listIncomes falhou: $incomesAfter", incomesAfter is CommandResult.Ok)
            assertTrue((incomesAfter as CommandResult.Ok).data.any { it.memberId == memberAId && it.cents == "750000" })

            // 3. Lançamento manual categorizado + lançamento manual SEM categoria (testa NULL em exportCsv)
            val manualDesc = "Compra sintetica E01 $runTag"
            val manualRes = txRepo.recordManualEntry(
                accountId = accountIndId!!,
                civilDate = "2026-11-10",
                description = manualDesc,
                cents = Cents(12_345L),
                direction = "OUT",
                economicType = "EXPENSE",
                categoryId = categoryId,
                payerId = memberAId,
                reason = "Despesa manual sintética no teste live",
            )
            assertTrue("recordManualEntry falhou: $manualRes", manualRes is CommandResult.Ok)

            val uncatDesc = "Lanche sem categoria $runTag"
            val uncatRes = txRepo.recordManualEntry(
                accountId = accountIndId,
                civilDate = "2026-11-11",
                description = uncatDesc,
                cents = Cents(2_500L),
                direction = "OUT",
                economicType = "EXPENSE",
                categoryId = null,
                payerId = memberAId,
                reason = "Despesa sem categoria para validar SQL NULL no export",
            )
            assertTrue("recordManualEntry sem categoria falhou: $uncatRes", uncatRes is CommandResult.Ok)

            val reviewTxRes = txRepo.listReviewTransactions(period)
            assertTrue("listReviewTransactions falhou: $reviewTxRes", reviewTxRes is CommandResult.Ok)
            assertTrue(
                "Lançamento manual deve aparecer em review_transactions_read",
                (reviewTxRes as CommandResult.Ok).data.any { it.description == manualDesc && it.cents == "12345" },
            )

            // 4. Importação CSV via Edge Function import-gateway (PREVIEW -> COMMIT -> LIST -> PREVIEW_UNDO -> UNDO)
            val csvText = "Data;Descricao;Valor\n" +
                "11/11/2026;Padaria Sintetica $runTag;-45,90\n" +
                "12/11/2026;Reembolso Sintetico $runTag;15,00\n"
            val parsedStmt = CsvParser.parse(csvText.toByteArray(StandardCharsets.UTF_8)).getOrThrow()
            assertEquals(2, parsedStmt.rows.size)

            val previewImportRes = txRepo.previewStatementImport(accountIndId, accountVersion = 1, statement = parsedStmt)
            assertTrue("import-gateway PREVIEW falhou: $previewImportRes", previewImportRes is CommandResult.Ok)
            val previewImportOk = previewImportRes as CommandResult.Ok

            val commitImportRes = txRepo.commitStatementImport(
                accountId = accountIndId,
                accountVersion = 1,
                approved = previewImportOk.data,
                version = previewImportOk.version,
                reason = "Importação CSV sintética live",
                statement = parsedStmt,
            )
            assertTrue("import-gateway COMMIT falhou: $commitImportRes", commitImportRes is CommandResult.Ok)
            val commitBatchId = (commitImportRes as CommandResult.Ok).data["batchId"]?.jsonPrimitive?.contentOrNull
                ?: commitImportRes.data["id"]?.jsonPrimitive?.contentOrNull

            val batchesRes = txRepo.listImportBatches()
            assertTrue("listImportBatches falhou: $batchesRes", batchesRes is CommandResult.Ok)
            val batch = (batchesRes as CommandResult.Ok).data.firstOrNull {
                commitBatchId == null || it.id == commitBatchId
            }
            assertNotNull("Lote importado deve existir em import_batches_read", batch)

            val previewUndoRes = txRepo.previewUndoImportBatch(batch!!.id)
            assertTrue("import-gateway PREVIEW_UNDO falhou: $previewUndoRes", previewUndoRes is CommandResult.Ok)
            val undoRes = txRepo.undoImportBatch(
                batchId = batch.id,
                approved = (previewUndoRes as CommandResult.Ok).data,
                version = batch.version,
                reason = "Desfazer lote CSV sintético no teste live",
            )
            assertTrue("import-gateway UNDO falhou: $undoRes", undoRes is CommandResult.Ok)

            // 5. Evidência financeira via evidence-gateway + segurança (IDOR, replay de PREPARE e EXE forjado)
            val commitmentPayload = buildJsonObject {
                put("description", "Conta de Energia Sintetica $runTag")
                put("total", "25000")
                put("period", "2026-11-01")
                put("dueDate", "2026-11-20")
                put("components", JsonArray(listOf(
                    buildJsonObject {
                        put("description", "Consumo mensal")
                        put("kind", "BASE")
                        put("cents", "25000")
                        put("policy", buildJsonObject { put("mode", "HALF") })
                    },
                )))
            }
            val commitPrevRes = gatewayA.rpc<JsonObject>(
                "preview_commitment",
                buildJsonObject { put("p_payload", commitmentPayload) },
            )
            assertTrue("preview_commitment falhou: $commitPrevRes", commitPrevRes is CommandResult.Ok)
            val createCommRes = gatewayA.rpc<JsonObject>(
                "create_commitment",
                buildJsonObject {
                    put("p_payload", commitmentPayload)
                    put("p_preview", (commitPrevRes as CommandResult.Ok).data)
                    put("p_version", 0)
                    put("p_key", UUID.randomUUID().toString())
                    put("p_reason", "Obrigação sintética para teste de evidência")
                },
            )
            assertTrue("create_commitment falhou: $createCommRes", createCommRes is CommandResult.Ok)
            val obligationId = (createCommRes as CommandResult.Ok).data["id"]?.jsonPrimitive?.contentOrNull
            assertNotNull("obligationId ausente", obligationId)

            val validPdfBytes = "%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n".toByteArray(StandardCharsets.US_ASCII)
            val validatedPdf = EvidenceValidator.validate("comprovante-$runTag.pdf", validPdfBytes).getOrThrow()
            val evidenceKey = UUID.randomUUID().toString()
            val uploadRes = reconRepo.uploadEvidence(
                targetKind = "OBLIGATION",
                targetId = obligationId!!,
                evidence = validatedPdf,
                bytes = validPdfBytes,
                key = evidenceKey,
            )
            assertTrue("evidence-gateway upload 3 etapas falhou: $uploadRes", uploadRes is CommandResult.Ok)

            val evidenceListRes = reconRepo.listEvidence("OBLIGATION", obligationId)
            assertTrue("listEvidence falhou: $evidenceListRes", evidenceListRes is CommandResult.Ok)
            val evidenceItem = (evidenceListRes as CommandResult.Ok).data.firstOrNull {
                it.fileName == "comprovante-$runTag.pdf"
            }
            assertNotNull("Comprovante ativo deve aparecer em list_financial_evidence", evidenceItem)

            // 5a. Replay de PREPARE com mesmo p_key após CONFIRM não pode gerar uploadUrl (impede sobrescrita de ACTIVE)
            val replayPrep = reconRepo.prepareEvidenceUpload("OBLIGATION", obligationId, validatedPdf, evidenceKey)
            assertTrue("Replay idempotente de PREPARE deve retornar Ok: $replayPrep", replayPrep is CommandResult.Ok)
            assertNull(
                "PREPARE após CONFIRM não pode emitir uploadUrl para sobrescrever comprovante ACTIVE",
                (replayPrep as CommandResult.Ok).data["uploadUrl"]?.jsonPrimitive?.contentOrNull,
            )

            // 5b. Teste negativo de segurança: arquivo EXE forjado como .pdf enviado direto à URL assinada
            val forgedExeBytes = byteArrayOf(0x4D, 0x5A, 0x90.toByte(), 0x00, 0x03, 0x00, 0x00, 0x00)
            val fakeMeta = ValidatedEvidence(
                fileName = "forjado-$runTag.pdf",
                mimeType = "application/pdf",
                sizeBytes = forgedExeBytes.size,
                sha256Hex = CsvParser.sha256Hex(forgedExeBytes),
            )
            val forgedKey = UUID.randomUUID().toString()
            val prepForged = reconRepo.prepareEvidenceUpload("OBLIGATION", obligationId, fakeMeta, forgedKey)
            assertTrue("PREPARE para teste negativo deveria reservar slot: $prepForged", prepForged is CommandResult.Ok)
            val prepForgedOk = prepForged as CommandResult.Ok
            val forgedUploadUrl = prepForgedOk.data["uploadUrl"]?.jsonPrimitive?.contentOrNull
            val forgedId = prepForgedOk.data["id"]?.jsonPrimitive?.contentOrNull
            assertNotNull("uploadUrl ausente", forgedUploadUrl)
            assertNotNull("id ausente", forgedId)

            val forgedPut = gatewayA.uploadBinaryPut(forgedUploadUrl!!, "application/pdf", forgedExeBytes)
            assertTrue("PUT no Storage falhou: $forgedPut", forgedPut is CommandResult.Ok)

            val forgedConfirm = gatewayA.invokeFunction<JsonObject>(
                functionName = "evidence-gateway",
                body = buildJsonObject {
                    put("action", "CONFIRM")
                    put("id", forgedId!!)
                    put("sha256", fakeMeta.sha256Hex)
                    put("size", forgedExeBytes.size)
                    put("version", prepForgedOk.version)
                    put("key", forgedKey)
                },
            )
            assertTrue(
                "CONFIRM deve rejeitar bytes forjados de EXE mascarados como PDF: $forgedConfirm",
                forgedConfirm is CommandResult.Failure && forgedConfirm.code == CommandErrorCode.VALIDATION_ERROR,
            )

            // 6. Plano mensal, conciliação (targets + candidates), funding, relatórios e export CSV (com NULL!)
            val monthlyPlanRes = recurrencesRepo.readMonthlyPlan(period)
            assertTrue("readMonthlyPlan falhou: $monthlyPlanRes", monthlyPlanRes is CommandResult.Ok)
            assertTrue(
                "readMonthlyPlan deve retornar categorias reais do período",
                (monthlyPlanRes as CommandResult.Ok).data.categories.isNotEmpty(),
            )

            val targetsRes = reconRepo.listTargets(period)
            assertTrue("listTargets falhou: $targetsRes", targetsRes is CommandResult.Ok)
            assertTrue(
                "listTargets deve incluir a obrigação criada",
                (targetsRes as CommandResult.Ok).data.any { it.obligationId == obligationId },
            )

            val candidatesRes = reconRepo.readCandidates(obligationId)
            assertTrue("readCandidates falhou: $candidatesRes", candidatesRes is CommandResult.Ok)

            val fundingPendingRes = debtsRepo.listFundingPending(period)
            assertTrue("listFundingPending falhou: $fundingPendingRes", fundingPendingRes is CommandResult.Ok)

            val settlementRes = reportsRepo.readMonthlySettlement(period)
            assertTrue("readMonthlySettlement falhou: $settlementRes", settlementRes is CommandResult.Ok)

            val reportRes = reportsRepo.readFinancialReport(period)
            assertTrue("readFinancialReport falhou: $reportRes", reportRes is CommandResult.Ok)

            val closureRes = reportsRepo.readPeriodClosure(period)
            assertTrue("readPeriodClosure falhou: $closureRes", closureRes is CommandResult.Ok)

            val opsRes = reportsRepo.readOperationalStatus()
            assertTrue("readOperationalStatus falhou: $opsRes", opsRes is CommandResult.Ok)

            val exportRes = reportsRepo.exportCsv("transactions", period, period)
            assertTrue("export-gateway CSV (com linha categoryId=null) falhou: $exportRes", exportRes is CommandResult.Ok)
            val csvOut = String((exportRes as CommandResult.Ok).data, StandardCharsets.UTF_8)
            assertTrue("CSV exportado deve incluir lançamento categorizado", csvOut.contains(manualDesc))
            assertTrue("CSV exportado deve incluir lançamento com categoryId=null", csvOut.contains(uncatDesc))
            val headerCols = csvOut.lineSequence().first().removePrefix("\uFEFF").split(";")
            assertEquals("Cabeçalho TRANSACTIONS deve ter 13 colunas conforme SQL 0048", 13, headerCols.size)

            // 7. Isolamento real entre famílias + proteção anti-IDOR em evidence-gateway
            val (authExt, gatewayExt) = authenticateAndEnsureReady(
                baseUrl = baseUrl,
                anonKey = anonKey,
                client = client,
                email = "externo@example.test",
                password = "synthetic-local-only",
                displayName = "Externo",
            )
            assertEquals("22222222-2222-4222-8222-222222222222", authExt.sessionState.value.householdId)

            val extHouseholdRepo = HouseholdRepository(gatewayExt)
            val extTxRepo = TransactionsRepository(gatewayExt)

            val extAccountsRes = extHouseholdRepo.listAccounts()
            assertTrue("listAccounts do externo falhou: $extAccountsRes", extAccountsRes is CommandResult.Ok)
            val extAccounts = (extAccountsRes as CommandResult.Ok).data
            assertFalse(
                "RLS violado: externo viu conta da família A!",
                extAccounts.any { it.id == accountIndId || it.name == accIndName || it.name == accJointName },
            )

            val extTxRes = extTxRepo.listReviewTransactions(period)
            assertTrue("listReviewTransactions do externo falhou: $extTxRes", extTxRes is CommandResult.Ok)
            assertFalse(
                "RLS violado: externo viu lançamento da família A!",
                (extTxRes as CommandResult.Ok).data.any { it.description == manualDesc },
            )

            // Tentativa de ataque cross-household IDOR: externo tenta destruir o PDF ativo da família A via CONFIRM!
            val victimStoragePath = "11111111-1111-4111-8111-111111111111/${evidenceItem!!.id}"
            val idorConfirm = gatewayExt.invokeFunction<JsonObject>(
                functionName = "evidence-gateway",
                body = buildJsonObject {
                    put("action", "CONFIRM")
                    put("id", evidenceItem.id)
                    put("storagePath", victimStoragePath)
                    put("sha256", "0".repeat(64))
                    put("version", 1)
                    put("key", UUID.randomUUID().toString())
                },
            )
            assertTrue(
                "Ataque cross-household IDOR em CONFIRM deve retornar FORBIDDEN: $idorConfirm",
                idorConfirm is CommandResult.Failure && idorConfirm.code == CommandErrorCode.FORBIDDEN,
            )

            // Prova final de integridade: o arquivo da família A permanece intacto após a tentativa de IDOR!
            val downloadedRes = reconRepo.downloadEvidenceBytes(evidenceItem.id)
            assertTrue("Comprovante da família A deve continuar íntegro após tentativa de IDOR: $downloadedRes", downloadedRes is CommandResult.Ok)
            assertArrayEquals(
                "Bytes baixados do Storage devem coincidir com o PDF enviado",
                validPdfBytes,
                (downloadedRes as CommandResult.Ok).data,
            )

            val deleteEvidenceRes = reconRepo.deleteEvidence(
                evidenceId = evidenceItem.id,
                version = evidenceItem.version,
                reason = "Limpeza de comprovante sintético no teste live",
            )
            assertTrue("evidence-gateway DELETE falhou: $deleteEvidenceRes", deleteEvidenceRes is CommandResult.Ok)
        } finally {
            client.close()
        }
    }
}
