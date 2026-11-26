package com.financasdocasal.app

import com.financasdocasal.app.data.remote.SupabaseGateway
import com.financasdocasal.app.data.repository.*
import com.financasdocasal.app.domain.importexport.CsvExporter
import com.financasdocasal.app.domain.importexport.CsvParser
import com.financasdocasal.app.domain.importexport.OfxParser
import com.financasdocasal.app.domain.model.CashLoanDto
import com.financasdocasal.app.domain.model.CommandErrorCode
import com.financasdocasal.app.domain.model.CommandResult
import com.financasdocasal.app.domain.model.FinancialReportSummary
import com.financasdocasal.app.domain.money.Cents
import com.financasdocasal.app.domain.money.MoneyParser
import com.financasdocasal.app.security.InMemorySessionStorage
import com.financasdocasal.app.ui.screens.settlement.SettlementReportsViewModel
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.*
import org.junit.Test
import java.nio.charset.Charset
import java.time.YearMonth

class ReviewFindingsRegressionTest {

    // Finding #1: PKCE URL contains code_challenge + state; refreshMembershipGate fails closed on SQL null or empty []
    @Test
    fun finding1OAuthPkceUrlHasChallengeAndStateAndMembershipFailsClosed() = runTest {
        val engine = MockEngine { req ->
            val h = headersOf(HttpHeaders.ContentType, ContentType.Application.Json.toString())
            when {
                req.url.encodedPath.endsWith("/rest/v1/my_membership") -> respond(
                    content = """[{"household_id":"hh1","member_id":"m1","display_name":"A","shared_policy_version":"2","accepted_policy_version":null,"shared_policy_accepted_at":null,"version":1}]""",
                    status = HttpStatusCode.OK,
                    headers = h,
                )
                else -> respond("[]", HttpStatusCode.OK, h)
            }
        }
        val auth = AuthRepository(
            baseUrl = "https://synthetic.supabase.co",
            publishableKey = "sb_pub",
            httpClient = HttpClient(engine),
            sessionStorage = InMemorySessionStorage(),
        )
        val oauthUrl = auth.buildGoogleOAuthUrl()
        assertTrue("URL OAuth deve conter code_challenge PKCE", oauthUrl.contains("code_challenge="))
        assertTrue("URL OAuth deve conter code_challenge_method=S256", oauthUrl.contains("code_challenge_method=S256"))
        assertTrue("URL OAuth deve conter state", oauthUrl.contains("state="))

        // SQL null em shared_policy_accepted_at NÃO pode virar string "null" e aprovar política
        auth.handleOAuthCallback("jwt", "ref", "u1", hasVerifiedFactor = true, factorId = "f1")
        auth.refreshMembershipGate()
        assertEquals(AuthGateState.ONBOARDING_REQUIRED, auth.sessionState.value.gate)
    }

    @Test
    fun finding1RefreshMembershipGateFailsClosedWhenEmptyOrError() = runTest {
        val engine = MockEngine {
            respond("[]", HttpStatusCode.OK, headersOf(HttpHeaders.ContentType, ContentType.Application.Json.toString()))
        }
        val auth = AuthRepository(
            baseUrl = "https://synthetic.supabase.co",
            publishableKey = "sb_pub",
            httpClient = HttpClient(engine),
            sessionStorage = InMemorySessionStorage(),
        )
        auth.handleOAuthCallback("jwt", "ref", "u1", hasVerifiedFactor = true, factorId = "f1")
        val ok = auth.refreshMembershipGate()
        assertFalse("Membership vazio nunca pode liberar READY_AAL2", ok)
        assertNotEquals(AuthGateState.READY_AAL2, auth.sessionState.value.gate)
    }

    // Finding #3: HTTP 204 void RPC (accept_shared_policy) succeeds; export SHA-256 uses newline-joined row arrays
    @Test
    fun finding3Http204VoidRpcSucceedsAndExportShaUsesNewlineJoinedRows() = runTest {
        val row1 = """["2026-11-10","Mercado","100000"]"""
        val row2 = """["2026-11-11","Farmácia","5000"]"""
        val pgSha = CsvParser.sha256Hex("$row1\n$row2".toByteArray(Charsets.UTF_8))

        val engine = MockEngine { req ->
            val h = headersOf(HttpHeaders.ContentType, ContentType.Application.Json.toString())
            when {
                req.url.encodedPath.endsWith("/rpc/accept_shared_policy") -> respond(
                    content = "",
                    status = HttpStatusCode.NoContent,
                )
                req.url.encodedPath.endsWith("/functions/v1/export-gateway") -> respond(
                    content = """{"ok":true,"data":{"rows":[$row1,$row2],"nextCursor":null,"totalRows":2,"sha256":"$pgSha"},"version":1,"correlationId":"11111111-1111-4111-8111-111111111111"}""",
                    status = HttpStatusCode.OK,
                    headers = h,
                )
                else -> respond("{}", HttpStatusCode.OK, h)
            }
        }
        val gw = SupabaseGateway("https://synthetic.supabase.co", "sb_pub", HttpClient(engine), { "jwt" })
        val policyRes = HouseholdRepository(gw).acceptSharedPolicy(1)
        assertTrue("HTTP 204 deve retornar CommandResult.Ok", policyRes is CommandResult.Ok<*>)

        val csvRes = SettlementReportsRepository(gw).exportCsv("transactions", YearMonth.of(2026, 11), YearMonth.of(2026, 11))
        assertTrue("Export SHA-256 com linhas separadas por \\n deve validar", csvRes is CommandResult.Ok<*>)
        val csvText = String((csvRes as CommandResult.Ok<ByteArray>).data, 3, csvRes.data.size - 3, Charsets.UTF_8)
        assertTrue("Cabeçalho CSV não pode ficar vazio", csvText.lines().first().contains("Data"))
    }

    // Finding #6: Regular HTTP 403 FORBIDDEN must NOT trigger onMfaRequired()
    @Test
    fun finding6Http403ForbiddenDoesNotTriggerMfaChallenge() = runTest {
        var mfaTriggered = false
        val engine = MockEngine {
            respond(
                content = """{"ok":false,"code":"FORBIDDEN","message":"Sem permissão.","correlationId":"11111111-1111-4111-8111-111111111111"}""",
                status = HttpStatusCode.Forbidden,
                headers = headersOf(HttpHeaders.ContentType, ContentType.Application.Json.toString()),
            )
        }
        val gw = SupabaseGateway(
            baseUrl = "https://synthetic.supabase.co",
            publishableKey = "sb_pub",
            httpClient = HttpClient(engine),
            accessTokenProvider = { "jwt" },
            onMfaRequired = { mfaTriggered = true },
        )
        val res = gw.selectViewRaw("accounts_read", emptyMap(), 50, 0, kotlinx.serialization.builtins.ListSerializer(JsonObject.serializer()))
        assertTrue(res is CommandResult.Failure && res.code == CommandErrorCode.FORBIDDEN)
        assertFalse("FORBIDDEN comum não deve acionar MFA challenge", mfaTriggered)
    }

    // Finding #7: Strict UTF-8 fails on Windows-1252 bytes; unclosed CSV quote rejected; OWASP escapes leading-space/newline formulas
    @Test
    fun finding7StrictUtf8UnclosedQuoteAndOwaspLeadingSpaceFormula() {
        val win1252Bytes = "Data;Descrição;Valor\r\n2026-11-10;Café;-10,00\r\n".toByteArray(Charset.forName("windows-1252"))
        assertTrue(
            "UTF-8 estrito deve rejeitar bytes Windows-1252 inválidos para permitir fallback",
            CsvParser.parse(win1252Bytes, Charsets.UTF_8, ';').isFailure,
        )

        val unclosedQuote = "Data;Descrição;Valor\n2026-11-10;\"Sem fechar;-10,00\n".toByteArray(Charsets.UTF_8)
        assertTrue("Aspas não fechadas devem falhar", CsvParser.parse(unclosedQuote, Charsets.UTF_8, ';').isFailure)

        val zeroOnlyOfx = "<OFX><BANKTRANLIST><STMTTRN><DTPOSTED>20261110<TRNAMT>0.00<FITID>1<MEMO>Zero</STMTTRN></BANKTRANLIST></OFX>"
        assertTrue("OFX sem linhas válidas após filtro de zero deve falhar", OfxParser.parse(zeroOnlyOfx.toByteArray()).isFailure)

        assertEquals("\"' =1+1\"", CsvExporter.escapeCell(" =1+1"))
        assertEquals("\"'\n=CMD\"", CsvExporter.escapeCell("\n=CMD"))
    }

    // Finding #8: parseDtoCents bounds check, CashLoanDto null != 0L, BigInteger income percentage without Long overflow
    @Test
    fun finding8OverflowAndFin07NullUnknownSafeguards() {
        assertNull("Inteiro acima de 64 bits não deve lançar NumberFormatException", MoneyParser.parseDtoCents("99999999999999999999999"))
        assertNull("Valor acima de MAX_STORED_MAGNITUDE deve retornar null", MoneyParser.parseDtoCents("1000000000000000"))

        val unknownLoan = CashLoanDto(id = "l1", creditorName = "Amigo", description = "Empréstimo", openCentsRaw = null)
        assertNull("FIN-07: openCents nulo não pode virar 0L", unknownLoan.openCents)

        val hugeReport = FinancialReportSummary(
            period = "2026-11-01",
            consumptionCents = 999_999_999_999_999L,
            confirmedIncomeCents = 999_999_999_999_999L,
        )
        assertEquals("100,0%", SettlementReportsViewModel.formatIncomeCommitment(hugeReport, false))
    }

    // Finding #5: AuthRepository signOut notifies all session-wipe listeners (including 401 path)
    @Test
    fun finding5SignOutNotifiesAllWipeListeners() {
        var wiped = false
        val auth = AuthRepository(
            baseUrl = "https://synthetic.supabase.co",
            publishableKey = "sb_pub",
            httpClient = HttpClient(MockEngine { respond("{}", HttpStatusCode.OK) }),
            sessionStorage = InMemorySessionStorage(),
        )
        auth.addOnSessionWipedListener { wiped = true }
        auth.enterDemoMode()
        auth.signOut()
        assertTrue("signOut deve acionar todos os listeners de limpeza de cache", wiped)
    }

    // Finding #3 & #4 & #9: Manual entry payload shape, 200-row chunking, 3-step evidence upload, paginated {rows} & INDIVIDUAL ownerId
    @Test
    fun finding3ManualPayloadChunkingEvidenceThreeStepAndIndividualOwnerId() = runTest {
        var manualBody = ""
        var importCalls = 0
        val evidenceSteps = mutableListOf<String>()
        var accountBody = ""

        val engine = MockEngine { req ->
            val h = headersOf(HttpHeaders.ContentType, ContentType.Application.Json.toString())
            val bodyText = (req.body as? io.ktor.http.content.TextContent)?.text.orEmpty()
            when {
                req.url.encodedPath.endsWith("/rpc/record_manual_entry") -> {
                    manualBody = bodyText
                    respond("""{"ok":true,"data":{},"version":1,"correlationId":"11111111-1111-4111-8111-111111111111"}""", HttpStatusCode.OK, h)
                }
                req.url.encodedPath.endsWith("/functions/v1/import-gateway") -> {
                    importCalls++
                    respond("""{"ok":true,"data":{"previewId":"prev-1"},"version":1,"correlationId":"11111111-1111-4111-8111-111111111111"}""", HttpStatusCode.OK, h)
                }
                req.url.encodedPath.endsWith("/functions/v1/evidence-gateway") -> {
                    if (bodyText.contains("PREPARE")) {
                        evidenceSteps.add("PREPARE")
                        respond("""{"ok":true,"data":{"id":"ev-1","uploadUrl":"https://storage.synthetic.local/upload/ev-1","storagePath":"hh/ev-1.pdf"},"version":1,"correlationId":"11111111-1111-4111-8111-111111111111"}""", HttpStatusCode.OK, h)
                    } else {
                        evidenceSteps.add("CONFIRM")
                        respond("""{"ok":true,"data":{"id":"ev-1","state":"ACTIVE"},"version":2,"correlationId":"11111111-1111-4111-8111-111111111111"}""", HttpStatusCode.OK, h)
                    }
                }
                req.url.host == "storage.synthetic.local" -> {
                    evidenceSteps.add("PUT")
                    respond("", HttpStatusCode.OK)
                }
                req.url.encodedPath.endsWith("/rpc/list_reconciliation_targets") -> {
                    respond(
                        """{"ok":true,"data":{"page":1,"pageSize":50,"total":1,"rows":[{"obligationId":"ob-1","description":"Aluguel","period":"2026-11-01","dueDate":"2026-11-10","originalExpectedCents":100000,"regularExpectedCents":100000,"adjustedDueCents":100000,"paidCents":0,"remainingCents":100000,"explanationStatus":"COMPLETE","version":1}]},"version":1,"correlationId":"11111111-1111-4111-8111-111111111111"}""",
                        HttpStatusCode.OK,
                        h,
                    )
                }
                req.url.encodedPath.endsWith("/rpc/create_manual_account") -> {
                    accountBody = bodyText
                    respond("""{"ok":true,"data":{},"version":1,"correlationId":"11111111-1111-4111-8111-111111111111"}""", HttpStatusCode.OK, h)
                }
                else -> respond("[]", HttpStatusCode.OK, h)
            }
        }
        val gw = SupabaseGateway("https://synthetic.supabase.co", "sb_pub", HttpClient(engine), { "jwt" })

        val txRepo = TransactionsRepository(gw)
        txRepo.recordManualEntry("acc-1", "2026-11-15", "Padaria", Cents(2500L), "DEBIT", "EXPENSE", null, "m-a", reason = "Teste")
        assertTrue(manualBody.contains("\"date\":\"2026-11-15\""))
        assertTrue(manualBody.contains("\"direction\":\"OUT\""))
        assertTrue(manualBody.contains("\"categoryId\":null"))
        assertTrue(manualBody.contains("\"obligationId\":null"))

        val rows250 = (1..250).map {
            com.financasdocasal.app.domain.importexport.ParsedStatementRow(it, "2026-11-01", "Item $it", 100L, "DEBIT")
        }
        val stmt = com.financasdocasal.app.domain.importexport.ParsedStatement("CSV", 5000, "abc", "BRL", rows = rows250)
        val previewRes = txRepo.previewStatementImport("acc-1", 1, stmt)
        assertTrue(previewRes is CommandResult.Ok<*>)
        assertEquals("250 linhas devem ser enviadas em 2 blocos de 200", 2, importCalls)

        val recRepo = ReconciliationRepository(gw)
        val targets = recRepo.listTargets(YearMonth.of(2026, 11))
        assertTrue(targets is CommandResult.Ok<*> && (targets as CommandResult.Ok).data.size == 1)

        val validPdf = com.financasdocasal.app.domain.importexport.EvidenceValidator.validate("recibo.pdf", "%PDF-1.7\nbody".toByteArray()).getOrThrow()
        val evRes = recRepo.uploadEvidence("OBLIGATION", "ob-1", validPdf, "%PDF-1.7\nbody".toByteArray())
        assertTrue(evRes is CommandResult.Ok<*>)
        assertEquals(listOf("PREPARE", "PUT", "CONFIRM"), evidenceSteps)

        val accVm = com.financasdocasal.app.ui.screens.accounts.AccountsViewModel(
            householdRepo = HouseholdRepository(gw),
            cardsRepo = CardsRepository(gw),
            currentMemberIdProvider = { "member-owner-a" },
        )
        assertTrue(accVm.createAccount("Conta Individual", "BANK", "INDIVIDUAL", "100,00", "Cadastro"))
        assertTrue("Conta INDIVIDUAL deve enviar ownerId real", accountBody.contains("\"ownerId\":\"member-owner-a\""))
    }
}
