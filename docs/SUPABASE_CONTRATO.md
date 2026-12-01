# Contrato do Backend Supabase — Finanças do Casal (Monorepo Android + Supabase)

**Origem:** 53 migrações originais restauradas de `archive/web-v1-final` + migração aditiva `202612010054_android_aal1_auth.sql` (`supabase/migrations/`, total de 54 migrações) + 3 Edge Functions Deno (`supabase/functions/`), unificadas neste mesmo repositório.  
**Autorização:** todas as leituras (`public.*_read`, `security_invoker = true`) e RPCs autenticadas exigem JWT válido do Supabase Auth em **`aal1`** (sem MFA TOTP) + membership ativo na allowlist (`private.allowed_identities`) + aceite da versão atual da política de visibilidade compartilhada (`my_membership`). A proteção de dispositivo é feita nativamente no Android via `BiometricPrompt` + Keystore AES-256-GCM + `FLAG_SECURE`. **Nenhuma `service_role` key é embutida no APK.**

> **Nota sobre e-mail/senha (Opção A):** `[auth.email] enable_signup = false` em `supabase/config.toml` e o hook `private.before_user_created` continuam bloqueando cadastros públicos via `/auth/v1/signup`. Contas por e-mail são provisionadas apenas administrativamente (ou via `seed.sql` local) e vinculadas à allowlist por `private.link_authorized_user`. Google OAuth PKCE (`financasdocasal://auth/callback`) aceita apenas e-mails presentes na allowlist.

---

## 1. Envelope Padrão `CommandResult`

Todas as RPCs de comando e Edge Functions retornam JSON estrito no formato:

```json
// Sucesso
{
  "ok": true,
  "data": { ... },
  "version": 1,
  "correlationId": "uuid"
}

// Falha
{
  "ok": false,
  "code": "VERSION_CONFLICT",
  "message": "Mensagem legível em pt-BR",
  "correlationId": "uuid",
  "retryAfterSeconds": 60
}
```

**Códigos de falha definidos:** `AUTH_REQUIRED`, `MFA_REQUIRED`, `FORBIDDEN`, `VALIDATION_ERROR`, `VERSION_CONFLICT`, `IDEMPOTENCY_CONFLICT`, `PERIOD_CLOSED`, `ALLOCATION_EXCEEDS_BALANCE`, `PROVIDER_UNAVAILABLE`, `CONSENT_EXPIRED`, `RATE_LIMITED`, `LEASE_LOST`, `RETRY_EXHAUSTED`, `MAPPING_REQUIRED`, `CREDENTIALS_REQUIRED`, `AUTHORIZATION_REQUIRED`, `PROVIDER_REJECTED`, `QUOTA_BLOCKED`.

**Convenções monetárias e temporais nos DTOs:**
- Centavos inteiros trafegam como **string decimal inteira** (`"43000"`, `"-5000"`, ou `null` quando desconhecido — nunca `0` por ausência).
- Datas civis usam `YYYY-MM-DD`; competências usam o primeiro dia do mês (`YYYY-MM-01`).
- Comandos mutáveis enviam `p_version` (CAS inteiro; `0` na criação quando aplicável), `p_key` (UUID de idempotência) e `p_reason` (justificativa textual de 3 a 500 caracteres).

---

## 2. Tabelas e Views `public.*_read` (PostgREST com JWT AAL1)

Paginação padrão das coleções: 50 registros por página com ordenação determinística.

### Identidade, Família e Auditoria
- `households` (table): `id, name, currency, timezone, shared_policy_version, pluggy_family_status, version, created_at, updated_at`
- `household_members` (table): `id, household_id, user_id, role, member_order, active, accepted_policy_version, shared_policy_accepted_at, version`
- `profiles` (table): `auth_user_id, display_name, version`
- `my_membership` (view): `member_id, household_id, user_id, display_name, role, member_order, active, shared_policy_version, accepted_policy_version, shared_policy_accepted_at, version`
- `my_onboarding` (view): `household_id, member_id, step, cutoff, income_cents, income_period, version, updated_at`
- `audit_events` (table, append-only): `id, household_id, actor_id, action, entity_id, changes, reason, correlation_id, reverses, created_at`
- `period_closures` (table): `id, household_id, period, snapshot, closed_at, reopened_at, version`

### Rendas, Contas e Categorias
- `income_periods_read`: `id, household_id, member_id, period, cents, confirmed, version, created_at, updated_at`
- `accounts_read`: `id, household_id, name, type (BANK|CASH|CREDIT_CARD), ownership (INDIVIDUAL|JOINT), owner_id, currency, balance_cents, balance_date, version`
- `categories_read`: `id, household_id, name, kind, archived, version`

### Lançamentos, Revisão, Regras, Transferências, Duplicados e Importação
- `transactions_read` / `transactions_history_read`: `id, household_id, account_id, source, source_date_raw, date_semantic, civil_date, period, description, cents, currency, direction, status, economic_type, category_id, payer_id, operational_member_id, canonical_id, reported_by, confirmed_by, confirmed_at, import_undone_at, version`
- `review_transactions_read` / `review_transactions_history_read`: estende transações com `account_name, account_type, ownership, owner_id, has_obligation, obligation_id, obligation_version, has_counterparty, responsibility, review_state, reviewed_by, reviewed_at, needs_review, original_cents, original_currency, merge_id, merge_version, source_instant`
- `transfer_transactions_read` / `transfer_transactions_history_read`: estende revisão com `active_transfer_id, has_payment, period_closed, transfer_needs_review`
- `transfer_links_read`: `id, household_id, kind (OWN_TRANSFER|CARD_PAYMENT|COUPLE_SETTLEMENT), state, cents, outgoing_transaction_id, incoming_transaction_id, from_member_id, to_member_id, outgoing, incoming, outgoing_basis, incoming_basis, cash_effects, consumption_delta, income_delta, needs_review, warnings, reversed_at, version`
- `classification_rules_read`: `id, household_id, name, mode (SUGGEST|AUTO), priority, active, criteria, classification, date_basis_confirmed, created_by, version`
- `classification_rule_applications_read` / `current_classification_rule_applications_read`: `id, household_id, transaction_id, rule_id, rule_version, rule_snapshot, state, reason_code, candidates, generated_obligation_id, undone_at, version`
- `duplicate_candidates_read`: `id, household_id, account_id, first_transaction_id, second_transaction_id, first_canonical_id, second_canonical_id, first_record, second_record, first_side, second_side, match_kind, matched_value, state, effective_state, merge_id, decision_reason, decided_by, decided_at, version`
- `transaction_duplicate_merges_read`: `id, household_id, candidate_id, canonical_id, shadow_id, state, reason, approved_preview, reversal_reason, reversed_by, reversed_at, version`
- `import_batches_read`: `id, household_id, account_id, format (CSV|OFX), state, currency, file_bytes, file_hash, mapping_hash, total_rows, inserted, unchanged, review, candidates, next_ordinal, options, source_account_reference, source_account_type, undone_at, version`
- `import_rows_read`: `id, household_id, batch_id, ordinal, external_id, outcome, transaction_id, origin_transaction_id, origin_version, canonical_id, canonical, data, import_undone_at`
- `obligations_read` / `obligations_history_read`: `id, household_id, commitment_id, commitment_kind, description, period, due_date, total, snapshot, card_purchase_account_id, version` (+ `cancelled, replacement_obligation_id, retired_at, retired_by, retired_by_occurrence_id, retirement_reason` no histórico)
- `transaction_obligation_links_read` / `transaction_obligation_links_history_read`: `household_id, transaction_id, obligation_id, cents, created_at`

### Cartões Próprios, Faturas e Parcelamentos
- `card_bills_read`: `id, household_id, account_id, account_name, owner_id, ownership, imported_bill_id, closing_date, due_date, total_cents, known_items_cents, unexplained_cents, item_count, unknown_item_count, pending_review_count, coverage_state (UNKNOWN|INCOMPLETE|COMPLETE), source_changed, source_snapshot, original_total_cents, original_currency, confirmed_by, version`
- `card_bill_items_read`: `id, household_id, bill_id, kind (TRANSACTION|ADJUSTMENT), description, cents, original_cents, original_currency, transaction_id, canonical_id, obligation_id, obligation_version, imported_charge_id, responsibility, needs_review, approved_basis, current_basis, removed_at`
- `card_bill_sources_read`, `card_bill_transaction_candidates_read`, `card_bill_payment_states_read`, `card_bill_payment_targets_read`, `card_payment_versions_read`, `card_bill_adjustments_read`, `card_bill_adjustment_candidates_read`, `card_bill_refund_candidates_read`
- `card_purchase_plans_read`: `id, household_id, account_id, description, total_cents, installment_count, contract_date, first_period, first_due_date, last_period, last_due_date, approval, version`
- `card_purchase_occurrences_read`, `card_purchase_candidates_read`, `card_purchase_matches_read`

### Recorrências, Calendário, Orçamento e Pagamentos/Acerto
- `recurrences_read`: `id, household_id, description, kind (FIXED|ADJUSTABLE|VARIABLE), category_id, account_id, beneficiary, expense_owner_id, operational_payer_id, interval_months, first_period, first_due_date, end_period, occurrence_count, final_period, final_due_date, regular_cents, estimated_cents, adjustment_index, adjustment_interval_months, adjustment_evidence, review_month, review_date, reminder_days, responsibility, version`
- `recurrence_charges_read`, `recurrence_occurrences_read`, `calendar_occurrences_read`, `calendar_notices_read`
- `monthly_limits_read`, `expected_incomes_read`
- `payments_read`, `payment_contributions_read`, `payment_allocations_read`, `payment_funding_read`, `payment_provisional_credits_read`
- `settlement_balances_read`: `household_id, member_id, confirmed, provisional`
- `settlement_postings_read`: `id, household_id, member_id, cents, posting_date, kind, payment_id, payment_version, opening_id, opening_version, reimbursement_id, reimbursement_version, reverses`
- `opening_balances_read`: `id, household_id, member_a, member_b, credit_a, credit_b, date, posting_date, status, proposed_by, accepted_by, accepted_at, version`

### Empréstimos e Cartões de Terceiros
- `third_parties_read`: `id, household_id, name`
- `cash_loans_read` / `cash_loan_installments_read`
- `third_party_cards_read` / `third_party_card_installments_read`

### Somente Leitura Operacional / Conexões (Pluggy permanece no backend)
- `connection_context`, `bank_connections_read`, `external_account_refs_read`, `sync_jobs_read`, `imported_bills_read`, `imported_transactions_read`

---

## 3. RPCs `public.*` Chamadas Diretamente pelo APK (JWT AAL1)

| Domínio | RPCs de Leitura / Prévia | RPCs de Comando (`p_key`, `p_version`, `p_reason`) |
|---|---|---|
| **Família e Onboarding** | `read_income_basis(p_period, p_projection?)` | `accept_shared_policy(p_version)`, `save_onboarding(p_name, p_cutoff?, p_income?, p_period?, p_step?, p_key?, p_version?)`, `update_household_name(p_name, p_version, p_key, p_reason, p_reverses?)`, `set_income_period(p_member, p_period, p_cents, p_confirmed?, p_version, p_key, p_reason)` |
| **Contas e Categorias** | views `accounts_read`, `categories_read` | `create_manual_account(p_payload, p_version, p_key, p_reason)`, `create_category(p_payload, p_version, p_key, p_reason)`, `set_category_archived(p_id, p_archived, p_version, p_key, p_reason)` |
| **Lançamentos e Revisão** | `preview_commitment(p_payload)`, `preview_transaction_classification(p_payload)` | `create_commitment(p_payload, p_preview, p_version, p_key, p_reason)`, `record_manual_entry(p_payload, p_version, p_key, p_reason)`, `classify_transactions(p_payload, p_preview, p_version, p_key, p_reason)` |
| **Regras Locais** | `preview_classification_rule_application(p_rule_id, p_records)`, `preview_undo_classification_rule_application(p_id)` | `save_classification_rule(p_id?, p_payload, p_version, p_key, p_reason)`, `set_classification_rule_active(p_id, p_active, p_version, p_key, p_reason)`, `apply_classification_rule(p_rule_id, p_records, p_preview, p_version, p_key, p_reason)`, `undo_classification_rule_application(p_id, p_preview, p_version, p_key, p_reason)` |
| **Transferências e Duplicados** | `preview_transfer_link(p_payload)`, `preview_transfer_reversal(p_id, p_version)`, `preview_duplicate_merge(p_payload)`, `preview_duplicate_merge_reversal(p_id, p_version)` | `save_transfer_link(p_payload, p_preview, p_version, p_key, p_reason)`, `reverse_transfer_link(p_id, p_preview, p_version, p_key, p_reason)`, `mark_duplicate_distinct(p_payload, p_version, p_key, p_reason)`, `merge_duplicate_transactions(p_payload, p_preview, p_version, p_key, p_reason)`, `reverse_duplicate_merge(p_id, p_preview, p_version, p_key, p_reason)` |
| **Cartões e Faturas** | `preview_card_bill(p_payload)`, `preview_card_purchase_plan(p_payload)`, `preview_card_purchase_match(p_payload)`, `preview_release_card_purchase_match(p_match_id)`, `preview_card_bill_payment(p_payload)`, `preview_card_bill_adjustment(p_payload)` | `save_card_bill(p_payload, p_preview, p_version, p_key, p_reason)`, `create_card_purchase_plan(p_payload, p_preview, p_version, p_key, p_reason)`, `save_card_purchase_match(p_payload, p_preview, p_version, p_key, p_reason)`, `release_card_purchase_match(p_match_id, p_preview, p_version, p_key, p_reason)`, `record_card_bill_payment(p_payload, p_preview, p_version, p_key, p_reason)`, `record_card_bill_adjustment(p_payload, p_preview, p_version, p_key, p_reason)` |
| **Recorrências, Calendário e Orçamento** | `calendar_month_day_counts(p_household, p_month, p_status?)`, `preview_recurrence_revision(p_payload)`, `read_monthly_plan(p_period, p_page?)` | `create_recurrence(p_payload, p_key)`, `set_recurrence_charge(p_id, p_period, p_cents, p_version, p_key, p_reason)`, `save_recurrence_revision(p_payload, p_preview, p_version, p_key, p_reason)`, `report_occurrence_payment(p_id, p_cents, p_paid_on, p_version, p_key, p_reason)`, `save_monthly_plan_entry(p_payload, p_version, p_key, p_reason)` |
| **Conciliação e Diferenças** | `list_reconciliation_targets(p_period, p_page?)`, `read_payment_candidates(p_obligation_id, p_mode?, p_account_id?, p_from?, p_to?, p_term?, p_page?)`, `preview_payment_match_evidence(p_payload)`, `preview_bank_reconciliation(p_payload)`, `read_bank_difference(p_obligation_id, p_payment_id)`, `preview_bank_difference(p_payload)`, `read_bank_reconciliation_reversal(p_payment_id)`, `preview_bank_reconciliation_reversal(p_payload)`, `list_financial_evidence(p_target_kind, p_target_id, p_page?)` | `approve_payment_match_evidence(p_payload, p_preview, p_key, p_reason)`, `record_bank_reconciliation(p_payload, p_preview, p_version, p_key, p_reason)`, `record_bank_difference(p_payload, p_preview, p_version, p_key, p_reason)`, `record_bank_reconciliation_reversal(p_payload, p_preview, p_version, p_key, p_reason)`, `preview_payment(p_payload)`, `record_payment(p_payload, p_preview, p_version, p_key, p_reason)`, `preview_payment_reversal(p_id, p_date, p_version)`, `reverse_payment(p_id, p_date, p_preview?, p_version, p_key, p_reason)` |
| **Empréstimos e Terceiros** | `list_cash_loan_receipts(p_period, p_page?)`, `preview_cash_loan(p_payload)`, `preview_third_party_card(p_payload)`, `list_debt_reconciliation_targets(p_period, p_page?)`, `read_debt_agreement(p_debt_id)`, `preview_debt_agreement(p_payload)`, `list_purchase_funding_pending(p_period, p_page?)`, `read_purchase_funding(p_obligation_id)`, `preview_purchase_funding(p_payload)` | `create_cash_loan(p_payload, p_preview, p_version, p_key, p_reason)`, `create_third_party_card(p_payload, p_preview, p_version, p_key, p_reason)`, `record_debt_agreement(p_payload, p_preview, p_version, p_key, p_reason)`, `record_purchase_funding(p_payload, p_preview, p_version, p_key, p_reason)` |
| **Acerto, Fechamento e Relatórios** | `read_monthly_settlement(p_period)`, `list_monthly_settlement_lines(p_period, p_block, p_page?)`, `read_settlement_event(p_id)`, `list_couple_reimbursement_links(p_page?)`, `read_couple_reimbursement(p_id)`, `preview_couple_reimbursement(p_id)`, `preview_couple_reimbursement_reversal(p_id, p_date)`, `read_period_closure(p_period)`, `list_period_closure_exceptions(p_period, p_version, p_kind, p_page?)`, `read_financial_report(p_period, p_page?)`, `list_financial_report_category(p_period, p_category, p_page?)`, `read_operational_status(p_page?)` | `propose_opening_balance(p_payload, p_version, p_key, p_reason)`, `accept_opening_balance(p_id, p_version, p_key, p_reason)`, `reverse_opening_balance(p_id, p_date, p_version, p_key, p_reason)`, `record_couple_reimbursement(p_id, p_excess, p_preview, p_version, p_key, p_reason)`, `reverse_couple_reimbursement(p_id, p_date, p_preview, p_version, p_key, p_reason)`, `close_period(p_period, p_acceptances, p_stamp, p_version, p_key, p_reason)`, `reopen_period(p_period, p_version, p_key, p_reason)`, `confirm_operational_plan(p_platform, p_confirmed, p_version, p_key, p_reason)` |

---

## 4. Contrato das 3 Supabase Edge Functions (`supabase/functions/`, JWT AAL1)

As 53 migrações originais permanecem preservadas e complementadas por `202612010054_android_aal1_auth.sql`. Os 3 fluxos cujas RPCs/Storage exigem `service_role` nas migrações `0016`, `0033`, `0036` e `0052` são encapsulados por 3 Edge Functions Deno finas em `supabase/functions/` (todas validam JWT via `auth.getUser(token)` em `_shared/auth.ts`, `verify_jwt = false` no `config.toml`, antes de acionar `service_role` somente no servidor):

### 4.1 `import-gateway` (Importação e Undo OFX/CSV)
- `POST /functions/v1/import-gateway` com JSON `{ "action": "PREVIEW" | "COMMIT" | "PREVIEW_UNDO" | "UNDO", ... }`:
  - `PREVIEW`: recebe `{ accountId, accountVersion, format, fileHash, fileBytes, totalRows, startOrdinal, currency, sourceAccountReference, sourceAccountType, rows }` (blocos de até 200 linhas, arquivo ≤ 2 MiB e ≤ 10.000 linhas) → executa `preview_file_import_batch` e retorna `CommandResult` (normalizando `version = 0` quando `batch === null`).
  - `COMMIT`: extrai o bloco interno `approval` de `approved`, resolve `p_version` (`0` para lote novo) e executa `commit_file_import_batch` por bloco de 200 linhas.
  - `PREVIEW_UNDO`: recebe `{ batchId }` → executa `preview_undo_file_import`.
  - `UNDO`: recebe `{ batchId, approved, version, key, reason }`, extrai `approval` e executa `undo_file_import`.

### 4.2 `evidence-gateway` (Comprovantes Privados `financial-evidence`)
- `POST /functions/v1/evidence-gateway` com JSON `{ "action": "PREPARE" | "CONFIRM" | "DOWNLOAD_TICKET" | "DELETE", ... }`:
  - `PREPARE`: `{ target: { kind: "OBLIGATION"|"PAYMENT"|"JUSTIFICATION", id }, name, type, size, key }` → reserva via `reserve_financial_evidence` (JWT do usuário) e gera URL assinada de upload no bucket privado `financial-evidence` (caminho relativo `/storage/v1/...` em HTTP local para compatibilidade com Docker, emulador `10.0.2.2` e LAN; HTTPS absoluto no Cloud).
  - `CONFIRM`: `{ id, sha256, version, key }` → valida autorização estrita via `authorize_financial_evidence` (ignorando qualquer `storagePath` do cliente), baixa o objeto do bucket privado, valida **magic bytes reais** (`PDF`/`JPEG`/`PNG` idênticos ao `mimeType` reservado), tamanho exato (≤ 5 MiB) e `SHA-256` no servidor (removendo o objeto somente quando `state = PENDING` se inválido) e chama `finalize_financial_evidence`.
  - `DOWNLOAD_TICKET`: `{ id }` → emite e consome ticket de 60s via `issue_financial_evidence_download` + `consume_financial_evidence_download` e devolve os bytes privados com `Cache-Control: private, no-store` e `X-Content-Type-Options: nosniff`.
  - `DELETE`: `{ id, version, key, confirmed: true, reason }` → chama `request_delete_financial_evidence`, remove fisicamente o arquivo do bucket quando `removalReady = true` e conclui com `finish_delete_financial_evidence`.

### 4.3 `export-gateway` (Exportação CSV Reservada com `SHA-256`)
- `POST /functions/v1/export-gateway` com JSON `{ "filters": { "dataset": "transactions"|"obligations"|"shares"|"debts"|"reconciliations", "fromMonth": "YYYY-MM", "toMonth": "YYYY-MM" }, "cursor"?: { "date": "YYYY-MM-DD", "key": "string" } }`:
  - Normaliza `dataset` para maiúsculas e `from`/`to` para `YYYY-MM-01`, executa `reserve_financial_export` (JWT do usuário) seguido de `read_reserved_financial_export` (`service_role` no servidor).
  - Retorna `CommandResult<ExportPageDto>` contendo `columns`, `rows` (matrizes de strings ordenadas), `nextCursor`, `totalRows` e `sha256` compatível com o cálculo local do Android (`rows.joinToString("\n")` em JSON compacto) antes de gravar o CSV protegido (UTF-8 BOM, `;`, escape OWASP) via SAF.
