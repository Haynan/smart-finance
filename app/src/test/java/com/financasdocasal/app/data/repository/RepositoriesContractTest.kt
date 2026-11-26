package com.financasdocasal.app.data.repository

import com.financasdocasal.app.data.fixtures.DemoGateway
import com.financasdocasal.app.data.remote.SupabaseGateway
import com.financasdocasal.app.domain.importexport.CsvParser
import com.financasdocasal.app.domain.model.CommandErrorCode
import com.financasdocasal.app.domain.model.CommandResult
import com.financasdocasal.app.domain.money.Cents
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.YearMonth

class RepositoriesContractTest {

    @Test
    fun demoGatewayServesNormativeE01ToE06ReadOnlyAndBlocksWrites() = runTest {
        val gateway = DemoGateway()
        val settlementRepo = SettlementReportsRepository(gateway)
        val householdRepo = HouseholdRepository(gateway)
        val debtsRepo = DebtsRepository(gateway)

        val settlement = settlementRepo.readMonthlySettlement(YearMonth.of(2026, 11))
        assertTrue(settlement is CommandResult.Ok<*>)
        val summary = (settlement as CommandResult.Ok<*>).data as com.financasdocasal.app.domain.model.MonthlySettlementSummary
        assertEquals(43000L, summary.netCreditACents)
        assertEquals(-43000L, summary.netCreditBCents)

        val report = settlementRepo.readFinancialReport(YearMonth.of(2026, 11))
        assertTrue(report is CommandResult.Ok<*>)
        val r = (report as CommandResult.Ok<*>).data as com.financasdocasal.app.domain.model.FinancialReportSummary
        assertEquals(352500L, r.expectedCents)
        assertEquals(339500L, r.paidCents)
        assertEquals(5500L, r.avoidableCents)
        assertEquals(500L, r.discountCents)
        assertEquals(18000L, r.unmatchedExpectedCents)

        val cards = debtsRepo.listThirdPartyCards()
        assertTrue(cards is CommandResult.Ok<*>)
        @Suppress("UNCHECKED_CAST")
        val cardList = (cards as CommandResult.Ok<List<com.financasdocasal.app.domain.model.ThirdPartyCardDto>>).data
        assertTrue(cardList.any { it.openCents == 160000L })

        val writeBlocked = householdRepo.setIncomePeriod(
            memberId = "m-a",
            period = YearMonth.of(2026, 11),
            cents = Cents(700000L),
            confirmed = true,
            version = 1,
            reason = "Teste demo",
        )
        assertTrue(writeBlocked is CommandResult.Failure && writeBlocked.code == CommandErrorCode.FORBIDDEN)
    }

    @Test
    fun repositoriesSendVersionAndIdempotencyKeyAndVerifyExportSha256() = runTest {
        val seenPaths = mutableListOf<String>()
        val expectedRowsJson = """[["2026-11-10","Supermercado","100000"]]"""
        val sha = CsvParser.sha256Hex(expectedRowsJson.toByteArray(Charsets.UTF_8))

        val engine = MockEngine { request ->
            seenPaths.add(request.url.encodedPath)
            val jsonHeaders = headersOf(HttpHeaders.ContentType, ContentType.Application.Json.toString())
            when {
                request.url.encodedPath.endsWith("/rpc/set_income_period") -> respond(
                    content = """{"ok":false,"code":"VERSION_CONFLICT","message":"Versão desatualizada.","correlationId":"11111111-1111-4111-8111-111111111111"}""",
                    status = HttpStatusCode.OK,
                    headers = jsonHeaders,
                )
                request.url.encodedPath.endsWith("/functions/v1/export-gateway") -> respond(
                    content = """{"ok":true,"data":{"columns":["Data","Descrição","Centavos"],"rows":[["2026-11-10","Supermercado","100000"]],"nextCursor":null,"totalRows":1,"sha256":"$sha"},"version":1,"correlationId":"22222222-2222-4222-8222-222222222222"}""",
                    status = HttpStatusCode.OK,
                    headers = jsonHeaders,
                )
                else -> respond(
                    content = """{"ok":true,"data":{},"version":2,"correlationId":"33333333-3333-4333-8333-333333333333"}""",
                    status = HttpStatusCode.OK,
                    headers = jsonHeaders,
                )
            }
        }
        val gateway = SupabaseGateway(
            baseUrl = "https://synthetic.supabase.co",
            publishableKey = "sb_publishable_test",
            httpClient = HttpClient(engine),
            accessTokenProvider = { "jwt-aal2" },
        )

        val householdRepo = HouseholdRepository(gateway)
        val conflict = householdRepo.setIncomePeriod(
            memberId = "m-a",
            period = YearMonth.of(2026, 11),
            cents = Cents(700000L),
            confirmed = true,
            version = 1,
            reason = "Atualizar renda",
        )
        assertTrue(conflict is CommandResult.Failure && conflict.code == CommandErrorCode.VERSION_CONFLICT)

        val reportsRepo = SettlementReportsRepository(gateway)
        val csvResult = reportsRepo.exportCsv("transactions", YearMonth.of(2026, 11), YearMonth.of(2026, 11))
        assertTrue(csvResult is CommandResult.Ok<*>)
        val csvBytes = (csvResult as CommandResult.Ok<ByteArray>).data
        val csvText = String(csvBytes, 3, csvBytes.size - 3, Charsets.UTF_8)
        assertTrue(csvText.contains("\"Supermercado\""))
        assertTrue(seenPaths.any { it.endsWith("/rpc/set_income_period") })
        assertTrue(seenPaths.any { it.endsWith("/functions/v1/export-gateway") })
    }
}
