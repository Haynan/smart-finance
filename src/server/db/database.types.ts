
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {

  "public": {
          Tables: {
            "audit_events": {
                  Row: {
                    "action": string,"actor_id": string,"changes": NonNullable<Json>,"correlation_id": string,"created_at": string,"entity_id": string,"household_id": string,"id": string,"reason": string,"reverses": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor_id": string,"changes": NonNullable<Json>,"correlation_id": string,"created_at"?: string,"entity_id": string,"household_id": string,"id"?: string,"reason": string,"reverses"?: string | null
                  }
                  Update: {
                    "action"?: string,"actor_id"?: string,"changes"?: NonNullable<Json>,"correlation_id"?: string,"created_at"?: string,"entity_id"?: string,"household_id"?: string,"id"?: string,"reason"?: string,"reverses"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "audit_events_household_id_actor_id_fkey"
      columns: ["household_id","actor_id"]
isOneToOne: false
      referencedRelation: "connection_context"
      referencedColumns: ["household_id","member_id"]
    },{
      foreignKeyName: "audit_events_household_id_actor_id_fkey"
      columns: ["household_id","actor_id"]
isOneToOne: false
      referencedRelation: "household_members"
      referencedColumns: ["household_id","id"]
    },{
      foreignKeyName: "audit_events_household_id_actor_id_fkey"
      columns: ["household_id","actor_id"]
isOneToOne: false
      referencedRelation: "my_membership"
      referencedColumns: ["household_id","member_id"]
    },{
      foreignKeyName: "audit_events_household_id_actor_id_fkey"
      columns: ["household_id","actor_id"]
isOneToOne: false
      referencedRelation: "settlement_balances_read"
      referencedColumns: ["household_id","member_id"]
    },{
      foreignKeyName: "audit_events_household_id_fkey"
      columns: ["household_id"]
isOneToOne: false
      referencedRelation: "households"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "audit_events_household_id_reverses_fkey"
      columns: ["household_id","reverses"]
isOneToOne: false
      referencedRelation: "audit_events"
      referencedColumns: ["household_id","id"]
    }
                  ]
                },"household_members": {
                  Row: {
                    "accepted_policy_version": string | null,"active": boolean,"created_at": string,"household_id": string,"id": string,"member_order": number,"role": string,"shared_policy_accepted_at": string | null,"updated_at": string,"user_id": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "accepted_policy_version"?: string | null,"active"?: boolean,"created_at"?: string,"household_id": string,"id"?: string,"member_order": number,"role": string,"shared_policy_accepted_at"?: string | null,"updated_at"?: string,"user_id": string,"version"?: number
                  }
                  Update: {
                    "accepted_policy_version"?: string | null,"active"?: boolean,"created_at"?: string,"household_id"?: string,"id"?: string,"member_order"?: number,"role"?: string,"shared_policy_accepted_at"?: string | null,"updated_at"?: string,"user_id"?: string,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "household_members_household_id_fkey"
      columns: ["household_id"]
isOneToOne: false
      referencedRelation: "households"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "household_members_user_id_fkey"
      columns: ["user_id"]
isOneToOne: true
      referencedRelation: "profiles"
      referencedColumns: ["auth_user_id"]
    }
                  ]
                },"households": {
                  Row: {
                    "created_at": string,"currency": string,"id": string,"name": string,"pluggy_family_status": string,"shared_policy_version": string,"timezone": string,"updated_at": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"currency"?: string,"id"?: string,"name": string,"pluggy_family_status"?: string,"shared_policy_version"?: string,"timezone"?: string,"updated_at"?: string,"version"?: number
                  }
                  Update: {
                    "created_at"?: string,"currency"?: string,"id"?: string,"name"?: string,"pluggy_family_status"?: string,"shared_policy_version"?: string,"timezone"?: string,"updated_at"?: string,"version"?: number
                  }
                  Relationships: [

                  ]
                },"onboarding_progress": {
                  Row: {
                    "created_at": string,"cutoff": string | null,"household_id": string,"income_cents": number | null,"income_period": string | null,"member_id": string,"step": string,"updated_at": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"cutoff"?: string | null,"household_id": string,"income_cents"?: number | null,"income_period"?: string | null,"member_id": string,"step": string,"updated_at"?: string,"version"?: number
                  }
                  Update: {
                    "created_at"?: string,"cutoff"?: string | null,"household_id"?: string,"income_cents"?: number | null,"income_period"?: string | null,"member_id"?: string,"step"?: string,"updated_at"?: string,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "onboarding_progress_household_id_member_id_fkey"
      columns: ["household_id","member_id"]
isOneToOne: false
      referencedRelation: "connection_context"
      referencedColumns: ["household_id","member_id"]
    },{
      foreignKeyName: "onboarding_progress_household_id_member_id_fkey"
      columns: ["household_id","member_id"]
isOneToOne: false
      referencedRelation: "household_members"
      referencedColumns: ["household_id","id"]
    },{
      foreignKeyName: "onboarding_progress_household_id_member_id_fkey"
      columns: ["household_id","member_id"]
isOneToOne: false
      referencedRelation: "my_membership"
      referencedColumns: ["household_id","member_id"]
    },{
      foreignKeyName: "onboarding_progress_household_id_member_id_fkey"
      columns: ["household_id","member_id"]
isOneToOne: false
      referencedRelation: "settlement_balances_read"
      referencedColumns: ["household_id","member_id"]
    }
                  ]
                },"period_closures": {
                  Row: {
                    "closed_at": string,"created_at": string,"household_id": string,"id": string,"period": string,"reopened_at": string | null,"snapshot": NonNullable<Json>,"updated_at": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "closed_at"?: string,"created_at"?: string,"household_id": string,"id"?: string,"period": string,"reopened_at"?: string | null,"snapshot": NonNullable<Json>,"updated_at"?: string,"version"?: number
                  }
                  Update: {
                    "closed_at"?: string,"created_at"?: string,"household_id"?: string,"id"?: string,"period"?: string,"reopened_at"?: string | null,"snapshot"?: NonNullable<Json>,"updated_at"?: string,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "period_closures_household_id_fkey"
      columns: ["household_id"]
isOneToOne: false
      referencedRelation: "households"
      referencedColumns: ["id"]
    }
                  ]
                },"profiles": {
                  Row: {
                    "auth_user_id": string,"created_at": string,"display_name": string,"updated_at": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "auth_user_id": string,"created_at"?: string,"display_name": string,"updated_at"?: string,"version"?: number
                  }
                  Update: {
                    "auth_user_id"?: string,"created_at"?: string,"display_name"?: string,"updated_at"?: string,"version"?: number
                  }
                  Relationships: [

                  ]
                }
          }
          Views: {
            "accounts_read": {
                  Row: {
                    "balance_cents": string | null,"balance_date": string | null,"created_at": string,"currency": string,"household_id": string,"id": string,"name": string,"owner_id": string | null,"ownership": string,"type": string,"updated_at": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                           "balance_cents"?: never,"balance_date"?: string | null,"created_at"?: string | null,"currency"?: string | null,"household_id"?: string | null,"id"?: string | null,"name"?: string | null,"owner_id"?: string | null,"ownership"?: string | null,"type"?: string | null,"updated_at"?: string | null,"version"?: number | null
                         }
                        Update: {
                           "balance_cents"?: never,"balance_date"?: string | null,"created_at"?: string | null,"currency"?: string | null,"household_id"?: string | null,"id"?: string | null,"name"?: string | null,"owner_id"?: string | null,"ownership"?: string | null,"type"?: string | null,"updated_at"?: string | null,"version"?: number | null
                         }
                        Relationships: [

                  ]
                },"bank_connections_read": {
                  Row: {
                    "connector_id": number,"connector_name": string | null,"consent_expires_at": string | null,"created_at": string,"failure_kind": string | null,"household_id": string,"id": string,"is_sandbox": boolean,"item_id": string,"last_attempt_at": string,"last_error_code": string | null,"last_success_at": string | null,"mode": string,"owner_id": string,"provider_status": string,"slot": string,"status": string,"updated_at": string,"verified_at": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                           "connector_id"?: number | null,"connector_name"?: string | null,"consent_expires_at"?: string | null,"created_at"?: string | null,"failure_kind"?: string | null,"household_id"?: string | null,"id"?: string | null,"is_sandbox"?: boolean | null,"item_id"?: string | null,"last_attempt_at"?: string | null,"last_error_code"?: string | null,"last_success_at"?: string | null,"mode"?: string | null,"owner_id"?: string | null,"provider_status"?: string | null,"slot"?: string | null,"status"?: string | null,"updated_at"?: string | null,"verified_at"?: string | null,"version"?: number | null
                         }
                        Update: {
                           "connector_id"?: number | null,"connector_name"?: string | null,"consent_expires_at"?: string | null,"created_at"?: string | null,"failure_kind"?: string | null,"household_id"?: string | null,"id"?: string | null,"is_sandbox"?: boolean | null,"item_id"?: string | null,"last_attempt_at"?: string | null,"last_error_code"?: string | null,"last_success_at"?: string | null,"mode"?: string | null,"owner_id"?: string | null,"provider_status"?: string | null,"slot"?: string | null,"status"?: string | null,"updated_at"?: string | null,"verified_at"?: string | null,"version"?: number | null
                         }
                        Relationships: [

                  ]
                },"calendar_notices_read": {
                  Row: {
                    "entity_id": string | null,"event_on": string | null,"household_id": string | null,"id": string | null,"kind": string | null,"label": string | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"calendar_occurrences_read": {
                  Row: {
                    "account_id": string | null,"adjusted_due_cents": string | null,"adjustment_cents": string | null,"amount_effective_period": string | null,"amount_revision": number | null,"approval": Json | null,"avoidable_cents": string | null,"calendar_payment_status": string | null,"category_id": string,"charge_cents": string | null,"created_at": string,"description": string,"discount_cents": string | null,"due_date": string,"estimated_cents": string | null,"expected_cents": string | null,"expense_owner_id": string | null,"explanation_status": string | null,"explanation_version": number | null,"household_id": string,"id": string,"kind": string,"obligation_id": string | null,"operational_payer_id": string,"original_amount_cents": string | null,"original_due_date": string,"overdue": boolean | null,"paid_cents": string | null,"payment_status": string | null,"period": string,"recurrence_id": string,"regular_cents": string | null,"remaining_cents": string | null,"reported_cents": string | null,"reported_paid_on": string | null,"reported_payment_id": string | null,"reported_payment_version": number | null,"reported_version": number | null,"responsibility": NonNullable<Json>,"responsibility_status": string | null,"sequence": number,"updated_at": string,"version": number
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"card_bill_adjustment_candidates_read": {
                  Row: {
                    "account_id": string | null,"bill_date": string | null,"bill_id": string | null,"cents": string | null,"description": string | null,"household_id": string | null,"item_id": string | null,"kind": string | null,"needs_review": boolean | null,"obligation_id": string | null,"origin_item_id": string | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"card_bill_adjustments_read": {
                  Row: {
                    "bill_id": string,"cents": string | null,"created_at": string,"household_id": string,"id": string,"item_id": string | null,"kind": string,"needs_review": boolean | null,"pending_cents": string | null,"posting_date": string,"review_reason": string | null,"snapshot": NonNullable<Json>,"source_bill_id": string | null,"source_transaction_id": string | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"card_bill_items_read": {
                  Row: {
                    "approved_basis": NonNullable<Json>,"bill_id": string,"canonical_id": string | null,"cents": string | null,"created_at": string,"current_basis": Json | null,"description": string,"household_id": string,"id": string,"imported_charge_id": string | null,"kind": string,"needs_review": boolean | null,"obligation_id": string | null,"obligation_version": number | null,"original_cents": string | null,"original_currency": string | null,"removed_at": string | null,"responsibility": string | null,"transaction_id": string | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"card_bill_payment_states_read": {
                  Row: {
                    "bill_id": string,"household_id": string,"open_cents": string | null,"paid_cents": string | null,"pending_cents": string | null,"reserved_cents": string | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"card_bill_payment_targets_read": {
                  Row: {
                    "bill_id": string,"capacity_cents": string | null,"description": string | null,"household_id": string,"item_id": string | null,"obligation_id": string | null,"open_cents": string | null,"reason": string | null,"used_cents": string | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"card_bill_refund_candidates_read": {
                  Row: {
                    "account_id": string,"cents": string | null,"date": string,"description": string,"household_id": string,"needs_review": boolean | null,"transaction_id": string,"version": number
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"card_bill_sources_read": {
                  Row: {
                    "account_id": string,"account_ref_id": string,"closing_date": string | null,"due_date": string | null,"existing_bill_id": string | null,"external_id": string,"finance_charges": Json | null,"household_id": string,"imported_bill_id": string,"original_currency": string | null,"original_total_cents": string | null,"reported_payments": Json | null,"source_snapshot": Json | null,"total_cents": string | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"card_bill_transaction_candidates_read": {
                  Row: {
                    "account_id": string | null,"active_bill_id": string | null,"cents": string | null,"date": string | null,"description": string | null,"household_id": string | null,"needs_review": boolean | null,"original_cents": string | null,"original_currency": string | null,"provenance": Json | null,"responsibility": string | null,"transaction_id": string | null,"version": number | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"card_bills_read": {
                  Row: {
                    "account_id": string,"account_name": string,"closing_date": string | null,"confirmed_by": string,"coverage_state": string | null,"created_at": string,"due_date": string | null,"household_id": string,"id": string,"imported_bill_id": string | null,"item_count": number | null,"known_items_cents": string | null,"original_currency": string | null,"original_total_cents": string | null,"owner_id": string | null,"ownership": string,"pending_review_count": number | null,"source_changed": boolean | null,"source_snapshot": Json | null,"total_cents": string | null,"unexplained_cents": string | null,"unknown_item_count": number | null,"updated_at": string,"version": number
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"card_payment_versions_read": {
                  Row: {
                    "bill_version": number,"card_bill_id": string,"created_at": string,"household_id": string,"kind": string,"payment_id": string,"payment_version": number,"snapshot": NonNullable<Json>,"transfer_link_id": string,"transfer_version": number
                  }
                  ComputedFields: never
                  Insert: {
                           "bill_version"?: number | null,"card_bill_id"?: string | null,"created_at"?: string | null,"household_id"?: string | null,"kind"?: string | null,"payment_id"?: string | null,"payment_version"?: number | null,"snapshot"?: Json | null,"transfer_link_id"?: string | null,"transfer_version"?: number | null
                         }
                        Update: {
                           "bill_version"?: number | null,"card_bill_id"?: string | null,"created_at"?: string | null,"household_id"?: string | null,"kind"?: string | null,"payment_id"?: string | null,"payment_version"?: number | null,"snapshot"?: Json | null,"transfer_link_id"?: string | null,"transfer_version"?: number | null
                         }
                        Relationships: [

                  ]
                },"card_purchase_candidates_read": {
                  Row: {
                    "account_id": string | null,"active_bill_id": string | null,"active_occurrence_id": string | null,"cents": string | null,"date": string | null,"description": string | null,"household_id": string | null,"needs_review": boolean | null,"original_cents": string | null,"original_currency": string | null,"provenance": Json | null,"responsibility": string | null,"transaction_id": string | null,"version": number | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"card_purchase_matches_read": {
                  Row: {
                    "approved_basis": NonNullable<Json>,"created_at": string,"created_by": string,"household_id": string,"id": string,"obligation_id": string,"occurrence_id": string,"release_reason": string | null,"released_at": string | null,"released_by": string | null,"state": string,"transaction_id": string
                  }
                  ComputedFields: never
                  Insert: {
                           "approved_basis"?: Json | null,"created_at"?: string | null,"created_by"?: string | null,"household_id"?: string | null,"id"?: string | null,"obligation_id"?: string | null,"occurrence_id"?: string | null,"release_reason"?: string | null,"released_at"?: string | null,"released_by"?: string | null,"state"?: string | null,"transaction_id"?: string | null
                         }
                        Update: {
                           "approved_basis"?: Json | null,"created_at"?: string | null,"created_by"?: string | null,"household_id"?: string | null,"id"?: string | null,"obligation_id"?: string | null,"occurrence_id"?: string | null,"release_reason"?: string | null,"released_at"?: string | null,"released_by"?: string | null,"state"?: string | null,"transaction_id"?: string | null
                         }
                        Relationships: [

                  ]
                },"card_purchase_occurrences_read": {
                  Row: {
                    "commitment_id": string,"due_date": string,"effective_obligation_id": string,"household_id": string,"id": string,"original_obligation_id": string,"period": string,"sequence": number,"snapshot": NonNullable<Json>,"total_cents": string | null,"version": number
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"card_purchase_plans_read": {
                  Row: {
                    "account_id": string | null,"approval": Json | null,"contract_date": string | null,"created_at": string,"description": string,"first_due_date": string | null,"first_period": string | null,"household_id": string,"id": string,"installment_count": number | null,"last_due_date": string | null,"last_period": string | null,"total_cents": string | null,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                           "account_id"?: string | null,"approval"?: Json | null,"contract_date"?: string | null,"created_at"?: string | null,"description"?: string | null,"first_due_date"?: string | null,"first_period"?: string | null,"household_id"?: string | null,"id"?: string | null,"installment_count"?: number | null,"last_due_date"?: never,"last_period"?: never,"total_cents"?: never,"version"?: number | null
                         }
                        Update: {
                           "account_id"?: string | null,"approval"?: Json | null,"contract_date"?: string | null,"created_at"?: string | null,"description"?: string | null,"first_due_date"?: string | null,"first_period"?: string | null,"household_id"?: string | null,"id"?: string | null,"installment_count"?: number | null,"last_due_date"?: never,"last_period"?: never,"total_cents"?: never,"version"?: number | null
                         }
                        Relationships: [

                  ]
                },"cash_loan_installments_read": {
                  Row: {
                    "adjusted_cents": string | null,"agreement_version": number | null,"due_date": string,"household_id": string,"loan_id": string,"obligation_id": string,"open_cents": string | null,"paid_cents": string | null,"period": string,"sequence": number,"total_cents": string | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"cash_loans_read": {
                  Row: {
                    "agreement_status": string | null,"agreement_version": number,"creditor_name": string,"description": string,"first_due_date": string | null,"household_id": string,"id": string,"last_due_date": string | null,"next_due_date": string | null,"open_cents": string | null,"preview": NonNullable<Json>,"remaining_installments": number | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"categories_read": {
                  Row: {
                    "archived": boolean,"created_at": string,"household_id": string,"id": string,"kind": string,"name": string,"updated_at": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                           "archived"?: boolean | null,"created_at"?: string | null,"household_id"?: string | null,"id"?: string | null,"kind"?: string | null,"name"?: string | null,"updated_at"?: string | null,"version"?: number | null
                         }
                        Update: {
                           "archived"?: boolean | null,"created_at"?: string | null,"household_id"?: string | null,"id"?: string | null,"kind"?: string | null,"name"?: string | null,"updated_at"?: string | null,"version"?: number | null
                         }
                        Relationships: [

                  ]
                },"classification_rule_applications_read": {
                  Row: {
                    "candidates": NonNullable<Json>,"created_at": string,"generated_obligation_id": string | null,"household_id": string,"id": string,"reason_code": string,"rule_id": string | null,"rule_snapshot": Json | null,"rule_version": number | null,"state": string,"transaction_id": string,"undone_at": string | null,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                           "candidates"?: Json | null,"created_at"?: string | null,"generated_obligation_id"?: string | null,"household_id"?: string | null,"id"?: string | null,"reason_code"?: string | null,"rule_id"?: string | null,"rule_snapshot"?: Json | null,"rule_version"?: number | null,"state"?: string | null,"transaction_id"?: string | null,"undone_at"?: string | null,"version"?: number | null
                         }
                        Update: {
                           "candidates"?: Json | null,"created_at"?: string | null,"generated_obligation_id"?: string | null,"household_id"?: string | null,"id"?: string | null,"reason_code"?: string | null,"rule_id"?: string | null,"rule_snapshot"?: Json | null,"rule_version"?: number | null,"state"?: string | null,"transaction_id"?: string | null,"undone_at"?: string | null,"version"?: number | null
                         }
                        Relationships: [

                  ]
                },"classification_rules_read": {
                  Row: {
                    "active": boolean,"classification": NonNullable<Json>,"created_at": string,"created_by": string,"criteria": NonNullable<Json>,"date_basis_confirmed": boolean,"household_id": string,"id": string,"mode": string,"name": string,"priority": number,"updated_at": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                           "active"?: boolean | null,"classification"?: Json | null,"created_at"?: string | null,"created_by"?: string | null,"criteria"?: Json | null,"date_basis_confirmed"?: boolean | null,"household_id"?: string | null,"id"?: string | null,"mode"?: string | null,"name"?: string | null,"priority"?: number | null,"updated_at"?: string | null,"version"?: number | null
                         }
                        Update: {
                           "active"?: boolean | null,"classification"?: Json | null,"created_at"?: string | null,"created_by"?: string | null,"criteria"?: Json | null,"date_basis_confirmed"?: boolean | null,"household_id"?: string | null,"id"?: string | null,"mode"?: string | null,"name"?: string | null,"priority"?: number | null,"updated_at"?: string | null,"version"?: number | null
                         }
                        Relationships: [

                  ]
                },"connection_context": {
                  Row: {
                    "has_other_personal_owner": boolean | null,"household_id": string,"member_id": string,"pluggy_family_status": string,"slot": string | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "household_members_household_id_fkey"
      columns: ["household_id"]
isOneToOne: false
      referencedRelation: "households"
      referencedColumns: ["id"]
    }
                  ]
                },"current_classification_rule_applications_read": {
                  Row: {
                    "candidates": NonNullable<Json>,"created_at": string,"generated_obligation_id": string | null,"household_id": string,"id": string,"reason_code": string,"rule_id": string | null,"rule_snapshot": Json | null,"rule_version": number | null,"state": string,"transaction_id": string,"undone_at": string | null,"version": number
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"duplicate_candidates_read": {
                  Row: {
                    "account_id": string,"created_at": string,"decided_at": string | null,"decided_by": string | null,"decision_reason": string | null,"effective_state": string | null,"first_canonical_id": string | null,"first_record": Json | null,"first_side": Json | null,"first_transaction_id": string,"household_id": string,"id": string,"match_kind": string,"matched_value": string | null,"merge_id": string | null,"second_canonical_id": string | null,"second_record": Json | null,"second_side": Json | null,"second_transaction_id": string,"state": string,"version": number
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"expected_incomes_read": {
                  Row: {
                    "cents": string | null,"description": string,"expected_on": string,"household_id": string,"id": string,"period": string | null,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                           "cents"?: never,"description"?: string | null,"expected_on"?: string | null,"household_id"?: string | null,"id"?: string | null,"period"?: string | null,"version"?: number | null
                         }
                        Update: {
                           "cents"?: never,"description"?: string | null,"expected_on"?: string | null,"household_id"?: string | null,"id"?: string | null,"period"?: string | null,"version"?: number | null
                         }
                        Relationships: [

                  ]
                },"external_account_refs_read": {
                  Row: {
                    "account_id": string,"connection_id": string,"created_at": string,"external_account_id": string,"household_id": string,"id": string,"provider_snapshot": Json | null,"provider_updated_at": string | null,"updated_at": string,"valid_from": string,"valid_until": string | null,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                           "account_id"?: string | null,"connection_id"?: string | null,"created_at"?: string | null,"external_account_id"?: string | null,"household_id"?: string | null,"id"?: string | null,"provider_snapshot"?: Json | null,"provider_updated_at"?: string | null,"updated_at"?: string | null,"valid_from"?: string | null,"valid_until"?: string | null,"version"?: number | null
                         }
                        Update: {
                           "account_id"?: string | null,"connection_id"?: string | null,"created_at"?: string | null,"external_account_id"?: string | null,"household_id"?: string | null,"id"?: string | null,"provider_snapshot"?: Json | null,"provider_updated_at"?: string | null,"updated_at"?: string | null,"valid_from"?: string | null,"valid_until"?: string | null,"version"?: number | null
                         }
                        Relationships: [

                  ]
                },"import_batches_read": {
                  Row: {
                    "account_id": string,"candidates": number,"created_at": string,"created_by": string,"currency": string,"file_bytes": number,"file_hash": string,"format": string,"household_id": string,"id": string,"inserted": number,"mapping_hash": string,"next_ordinal": number,"options": NonNullable<Json>,"review": number,"source_account_reference": string | null,"source_account_type": string | null,"state": string,"total_rows": number,"unchanged": number,"undone_at": string | null,"updated_at": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                           "account_id"?: string | null,"candidates"?: number | null,"created_at"?: string | null,"created_by"?: string | null,"currency"?: string | null,"file_bytes"?: number | null,"file_hash"?: string | null,"format"?: string | null,"household_id"?: string | null,"id"?: string | null,"inserted"?: number | null,"mapping_hash"?: string | null,"next_ordinal"?: number | null,"options"?: Json | null,"review"?: number | null,"source_account_reference"?: string | null,"source_account_type"?: string | null,"state"?: string | null,"total_rows"?: number | null,"unchanged"?: number | null,"undone_at"?: string | null,"updated_at"?: string | null,"version"?: number | null
                         }
                        Update: {
                           "account_id"?: string | null,"candidates"?: number | null,"created_at"?: string | null,"created_by"?: string | null,"currency"?: string | null,"file_bytes"?: number | null,"file_hash"?: string | null,"format"?: string | null,"household_id"?: string | null,"id"?: string | null,"inserted"?: number | null,"mapping_hash"?: string | null,"next_ordinal"?: number | null,"options"?: Json | null,"review"?: number | null,"source_account_reference"?: string | null,"source_account_type"?: string | null,"state"?: string | null,"total_rows"?: number | null,"unchanged"?: number | null,"undone_at"?: string | null,"updated_at"?: string | null,"version"?: number | null
                         }
                        Relationships: [

                  ]
                },"import_rows_read": {
                  Row: {
                    "batch_id": string,"canonical": Json | null,"canonical_id": string | null,"created_at": string,"data": Json | null,"external_id": string | null,"household_id": string,"id": string,"import_undone_at": string | null,"ordinal": number,"origin_transaction_id": string,"origin_version": number,"outcome": string,"transaction_id": string
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"imported_bills_read": {
                  Row: {
                    "account_id": string,"account_ref_id": string,"connection_id": string,"data": NonNullable<Json>,"external_id": string,"household_id": string,"id": string,"last_seen_at": string
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"imported_transactions_read": {
                  Row: {
                    "account_id": string,"account_ref_id": string,"canonical_id": string | null,"card_metadata": Json | null,"cents": string | null,"civil_date": string,"connection_id": string,"date_semantic": string,"description": string,"direction": string,"economic_type": string,"external_id": string,"household_id": string,"instant": string | null,"last_seen_at": string,"needs_review": boolean | null,"origin_transaction_id": string,"origin_version": number,"original_cents": string | null,"original_currency": string | null,"provider_code": string | null,"provider_id": string | null,"provider_updated_at": string | null,"ref_id": string,"source_date_raw": string,"status": string,"transaction_id": string
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"income_periods_read": {
                  Row: {
                    "cents": string | null,"confirmed": boolean,"created_at": string,"household_id": string,"id": string,"member_id": string,"period": string,"updated_at": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                           "cents"?: never,"confirmed"?: boolean | null,"created_at"?: string | null,"household_id"?: string | null,"id"?: string | null,"member_id"?: string | null,"period"?: string | null,"updated_at"?: string | null,"version"?: number | null
                         }
                        Update: {
                           "cents"?: never,"confirmed"?: boolean | null,"created_at"?: string | null,"household_id"?: string | null,"id"?: string | null,"member_id"?: string | null,"period"?: string | null,"updated_at"?: string | null,"version"?: number | null
                         }
                        Relationships: [

                  ]
                },"monthly_limits_read": {
                  Row: {
                    "category_id": string,"household_id": string,"id": string,"limit_cents": string | null,"period": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                           "category_id"?: string | null,"household_id"?: string | null,"id"?: string | null,"limit_cents"?: never,"period"?: string | null,"version"?: number | null
                         }
                        Update: {
                           "category_id"?: string | null,"household_id"?: string | null,"id"?: string | null,"limit_cents"?: never,"period"?: string | null,"version"?: number | null
                         }
                        Relationships: [

                  ]
                },"my_membership": {
                  Row: {
                    "accepted_policy_version": string | null,"active": boolean,"display_name": string,"household_id": string,"member_id": string,"member_order": number,"role": string,"shared_policy_accepted_at": string | null,"shared_policy_version": string,"user_id": string,"version": number
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "household_members_household_id_fkey"
      columns: ["household_id"]
isOneToOne: false
      referencedRelation: "households"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "household_members_user_id_fkey"
      columns: ["user_id"]
isOneToOne: true
      referencedRelation: "profiles"
      referencedColumns: ["auth_user_id"]
    }
                  ]
                },"my_onboarding": {
                  Row: {
                    "cutoff": string | null,"household_id": string,"income_cents": string | null,"income_period": string | null,"member_id": string,"step": string,"updated_at": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                           "cutoff"?: string | null,"household_id"?: string | null,"income_cents"?: never,"income_period"?: string | null,"member_id"?: string | null,"step"?: string | null,"updated_at"?: string | null,"version"?: number | null
                         }
                        Update: {
                           "cutoff"?: string | null,"household_id"?: string | null,"income_cents"?: never,"income_period"?: string | null,"member_id"?: string | null,"step"?: string | null,"updated_at"?: string | null,"version"?: number | null
                         }
                        Relationships: [
                    {
      foreignKeyName: "onboarding_progress_household_id_member_id_fkey"
      columns: ["household_id","member_id"]
isOneToOne: false
      referencedRelation: "connection_context"
      referencedColumns: ["household_id","member_id"]
    },{
      foreignKeyName: "onboarding_progress_household_id_member_id_fkey"
      columns: ["household_id","member_id"]
isOneToOne: false
      referencedRelation: "household_members"
      referencedColumns: ["household_id","id"]
    },{
      foreignKeyName: "onboarding_progress_household_id_member_id_fkey"
      columns: ["household_id","member_id"]
isOneToOne: false
      referencedRelation: "my_membership"
      referencedColumns: ["household_id","member_id"]
    },{
      foreignKeyName: "onboarding_progress_household_id_member_id_fkey"
      columns: ["household_id","member_id"]
isOneToOne: false
      referencedRelation: "settlement_balances_read"
      referencedColumns: ["household_id","member_id"]
    }
                  ]
                },"obligations_history_read": {
                  Row: {
                    "cancelled": boolean | null,"commitment_id": string,"commitment_kind": string,"created_at": string,"description": string,"due_date": string,"household_id": string,"id": string,"period": string,"replacement_obligation_id": string | null,"retired_at": string | null,"retired_by": string | null,"retired_by_occurrence_id": string | null,"retirement_reason": string | null,"snapshot": NonNullable<Json>,"total": string | null,"version": number
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"obligations_read": {
                  Row: {
                    "card_purchase_account_id": string | null,"commitment_id": string,"commitment_kind": string,"created_at": string,"description": string,"due_date": string,"household_id": string,"id": string,"period": string,"snapshot": NonNullable<Json>,"total": string | null,"version": number
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"opening_balances_read": {
                  Row: {
                    "accepted_at": string | null,"accepted_by": string | null,"created_at": string,"credit_a": string | null,"credit_b": string | null,"date": string,"household_id": string,"id": string,"member_a": string,"member_b": string,"posting_date": string,"proposed_by": string,"status": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                           "accepted_at"?: string | null,"accepted_by"?: string | null,"created_at"?: string | null,"credit_a"?: never,"credit_b"?: never,"date"?: string | null,"household_id"?: string | null,"id"?: string | null,"member_a"?: string | null,"member_b"?: string | null,"posting_date"?: string | null,"proposed_by"?: string | null,"status"?: string | null,"version"?: number | null
                         }
                        Update: {
                           "accepted_at"?: string | null,"accepted_by"?: string | null,"created_at"?: string | null,"credit_a"?: never,"credit_b"?: never,"date"?: string | null,"household_id"?: string | null,"id"?: string | null,"member_a"?: string | null,"member_b"?: string | null,"posting_date"?: string | null,"proposed_by"?: string | null,"status"?: string | null,"version"?: number | null
                         }
                        Relationships: [

                  ]
                },"payment_allocations_read": {
                  Row: {
                    "basis": string,"card_bill_item_id": string | null,"cents": string | null,"financed_a": string | null,"financed_b": string | null,"household_id": string,"id": string,"obligation_id": string,"payment_id": string,"payment_version": number,"projected_cents": string | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"payment_contributions_read": {
                  Row: {
                    "applied_cents": string | null,"cents": string | null,"household_id": string,"member_id": string,"payment_id": string,"payment_version": number,"pending_cents": string | null
                  }
                  ComputedFields: never
                  Insert: {
                           "applied_cents"?: never,"cents"?: never,"household_id"?: string | null,"member_id"?: string | null,"payment_id"?: string | null,"payment_version"?: number | null,"pending_cents"?: never
                         }
                        Update: {
                           "applied_cents"?: never,"cents"?: never,"household_id"?: string | null,"member_id"?: string | null,"payment_id"?: string | null,"payment_version"?: number | null,"pending_cents"?: never
                         }
                        Relationships: [

                  ]
                },"payment_funding_read": {
                  Row: {
                    "basis": NonNullable<Json>,"household_id": string,"payment_id": string,"payment_version": number
                  }
                  ComputedFields: never
                  Insert: {
                           "basis"?: Json | null,"household_id"?: string | null,"payment_id"?: string | null,"payment_version"?: number | null
                         }
                        Update: {
                           "basis"?: Json | null,"household_id"?: string | null,"payment_id"?: string | null,"payment_version"?: number | null
                         }
                        Relationships: [

                  ]
                },"payment_provisional_credits_read": {
                  Row: {
                    "credits": Json | null,"funding": Json | null,"household_id": string | null,"payment_id": string | null,"payment_version": number | null,"pending_contributions": Json | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"payments_read": {
                  Row: {
                    "amount": string | null,"bank_paid_on": string | null,"bank_reversal_version": number | null,"card_bill_id": string | null,"confirmed_at": string | null,"confirmed_by": string | null,"created_at": string,"household_id": string,"id": string,"member_a": string,"member_b": string,"paid_on": string,"posting_date": string,"reported_by": string,"source": string,"status": string,"transaction_id": string,"transfer_link_id": string | null,"version": number
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"recurrence_charges_read": {
                  Row: {
                    "cents": string | null,"household_id": string,"period": string,"recurrence_id": string
                  }
                  ComputedFields: never
                  Insert: {
                           "cents"?: never,"household_id"?: string | null,"period"?: string | null,"recurrence_id"?: string | null
                         }
                        Update: {
                           "cents"?: never,"household_id"?: string | null,"period"?: string | null,"recurrence_id"?: string | null
                         }
                        Relationships: [

                  ]
                },"recurrence_occurrences_read": {
                  Row: {
                    "account_id": string | null,"adjusted_due_cents": string | null,"adjustment_cents": string | null,"amount_effective_period": string | null,"amount_revision": number | null,"approval": Json | null,"avoidable_cents": string | null,"category_id": string,"charge_cents": string | null,"created_at": string,"description": string,"discount_cents": string | null,"due_date": string,"estimated_cents": string | null,"expected_cents": string | null,"expense_owner_id": string | null,"explanation_status": string | null,"explanation_version": number | null,"household_id": string,"id": string,"kind": string,"obligation_id": string | null,"operational_payer_id": string,"original_amount_cents": string | null,"original_due_date": string,"overdue": boolean | null,"paid_cents": string | null,"payment_status": string | null,"period": string,"recurrence_id": string,"regular_cents": string | null,"remaining_cents": string | null,"responsibility": NonNullable<Json>,"responsibility_status": string | null,"sequence": number,"updated_at": string,"version": number
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"recurrences_read": {
                  Row: {
                    "account_id": string | null,"adjustment_evidence": string | null,"adjustment_index": string | null,"adjustment_interval_months": number | null,"beneficiary": string | null,"category_id": string,"description": string,"end_period": string | null,"estimated_cents": string | null,"expense_owner_id": string | null,"final_due_date": string | null,"final_period": string | null,"first_due_date": string,"first_period": string,"household_id": string,"id": string,"interval_months": number,"kind": string,"occurrence_count": number | null,"operational_payer_id": string,"regular_cents": string | null,"reminder_days": number | null,"responsibility": Json | null,"review_date": string | null,"review_month": number | null,"version": number
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"review_transactions_history_read": {
                  Row: {
                    "account_id": string | null,"account_name": string,"account_type": string,"canonical_id": string | null,"category_id": string | null,"cents": string | null,"civil_date": string | null,"confirmed_at": string | null,"confirmed_by": string | null,"created_at": string | null,"currency": string | null,"date_semantic": string | null,"description": string | null,"direction": string | null,"economic_type": string | null,"has_counterparty": boolean | null,"has_obligation": boolean | null,"household_id": string | null,"id": string | null,"import_undone_at": string | null,"merge_id": string | null,"merge_version": number | null,"needs_review": boolean | null,"obligation_id": string | null,"obligation_version": number | null,"operational_member_id": string | null,"original_cents": string | null,"original_currency": string | null,"owner_id": string | null,"ownership": string,"payer_id": string | null,"period": string | null,"reported_by": string | null,"responsibility": string | null,"review_state": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"source": string | null,"source_date_raw": string | null,"source_instant": string | null,"status": string | null,"updated_at": string | null,"version": number | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"review_transactions_read": {
                  Row: {
                    "account_id": string | null,"account_name": string,"account_type": string,"canonical_id": string | null,"category_id": string | null,"cents": string | null,"civil_date": string | null,"confirmed_at": string | null,"confirmed_by": string | null,"created_at": string | null,"currency": string | null,"date_semantic": string | null,"description": string | null,"direction": string | null,"economic_type": string | null,"has_counterparty": boolean | null,"has_obligation": boolean | null,"household_id": string | null,"id": string | null,"import_undone_at": string | null,"merge_id": string | null,"merge_version": number | null,"needs_review": boolean | null,"obligation_id": string | null,"obligation_version": number | null,"operational_member_id": string | null,"original_cents": string | null,"original_currency": string | null,"owner_id": string | null,"ownership": string,"payer_id": string | null,"period": string | null,"reported_by": string | null,"responsibility": string | null,"review_state": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"source": string | null,"source_date_raw": string | null,"source_instant": string | null,"status": string | null,"updated_at": string | null,"version": number | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"settlement_balances_read": {
                  Row: {
                    "confirmed": string | null,"household_id": string,"member_id": string,"provisional": string | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "household_members_household_id_fkey"
      columns: ["household_id"]
isOneToOne: false
      referencedRelation: "households"
      referencedColumns: ["id"]
    }
                  ]
                },"settlement_postings_read": {
                  Row: {
                    "cents": string | null,"household_id": string,"id": string,"kind": string,"member_id": string,"opening_id": string | null,"opening_version": number | null,"payment_id": string | null,"payment_version": number | null,"posting_date": string,"reimbursement_id": string | null,"reimbursement_version": number | null,"reverses": string | null
                  }
                  ComputedFields: never
                  Insert: {
                           "cents"?: never,"household_id"?: string | null,"id"?: string | null,"kind"?: string | null,"member_id"?: string | null,"opening_id"?: string | null,"opening_version"?: number | null,"payment_id"?: string | null,"payment_version"?: number | null,"posting_date"?: string | null,"reimbursement_id"?: string | null,"reimbursement_version"?: number | null,"reverses"?: string | null
                         }
                        Update: {
                           "cents"?: never,"household_id"?: string | null,"id"?: string | null,"kind"?: string | null,"member_id"?: string | null,"opening_id"?: string | null,"opening_version"?: number | null,"payment_id"?: string | null,"payment_version"?: number | null,"posting_date"?: string | null,"reimbursement_id"?: string | null,"reimbursement_version"?: number | null,"reverses"?: string | null
                         }
                        Relationships: [

                  ]
                },"sync_jobs_read": {
                  Row: {
                    "connection_id": string,"consecutive_failures": number,"household_id": string,"id": string,"last_completed_at": string | null,"last_error_code": string | null,"last_progress_at": string | null,"next_attempt_at": string | null,"requested_at": string,"state": string,"updated_at": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                           "connection_id"?: string | null,"consecutive_failures"?: number | null,"household_id"?: string | null,"id"?: string | null,"last_completed_at"?: string | null,"last_error_code"?: string | null,"last_progress_at"?: string | null,"next_attempt_at"?: string | null,"requested_at"?: string | null,"state"?: string | null,"updated_at"?: string | null,"version"?: number | null
                         }
                        Update: {
                           "connection_id"?: string | null,"consecutive_failures"?: number | null,"household_id"?: string | null,"id"?: string | null,"last_completed_at"?: string | null,"last_error_code"?: string | null,"last_progress_at"?: string | null,"next_attempt_at"?: string | null,"requested_at"?: string | null,"state"?: string | null,"updated_at"?: string | null,"version"?: number | null
                         }
                        Relationships: [

                  ]
                },"third_parties_read": {
                  Row: {
                    "household_id": string,"id": string,"name": string
                  }
                  ComputedFields: never
                  Insert: {
                           "household_id"?: string | null,"id"?: string | null,"name"?: string | null
                         }
                        Update: {
                           "household_id"?: string | null,"id"?: string | null,"name"?: string | null
                         }
                        Relationships: [

                  ]
                },"third_party_card_installments_read": {
                  Row: {
                    "adjusted_cents": string | null,"agreement_version": number | null,"card_id": string,"due_date": string,"household_id": string,"obligation_id": string,"open_cents": string | null,"paid_cents": string | null,"period": string,"plan_kind": string | null,"sequence": number,"total_cents": string | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"third_party_cards_read": {
                  Row: {
                    "acquisition_last_due_date": string | null,"agreement_status": string | null,"agreement_version": number,"creditor_name": string,"description": string,"household_id": string,"id": string,"next_due_date": string | null,"open_cents": string | null,"preview": NonNullable<Json>,"remaining_installments": number | null,"repayment_last_due_date": string | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"transaction_duplicate_merges_read": {
                  Row: {
                    "approved_preview": NonNullable<Json>,"candidate_id": string,"canonical_id": string,"created_at": string,"created_by": string,"household_id": string,"id": string,"reason": string,"reversal_reason": string | null,"reversed_at": string | null,"reversed_by": string | null,"shadow_id": string,"state": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                           "approved_preview"?: Json | null,"candidate_id"?: string | null,"canonical_id"?: string | null,"created_at"?: string | null,"created_by"?: string | null,"household_id"?: string | null,"id"?: string | null,"reason"?: string | null,"reversal_reason"?: string | null,"reversed_at"?: string | null,"reversed_by"?: string | null,"shadow_id"?: string | null,"state"?: string | null,"version"?: number | null
                         }
                        Update: {
                           "approved_preview"?: Json | null,"candidate_id"?: string | null,"canonical_id"?: string | null,"created_at"?: string | null,"created_by"?: string | null,"household_id"?: string | null,"id"?: string | null,"reason"?: string | null,"reversal_reason"?: string | null,"reversed_at"?: string | null,"reversed_by"?: string | null,"shadow_id"?: string | null,"state"?: string | null,"version"?: number | null
                         }
                        Relationships: [

                  ]
                },"transaction_obligation_links_history_read": {
                  Row: {
                    "cents": string | null,"created_at": string,"household_id": string,"obligation_id": string,"transaction_id": string
                  }
                  ComputedFields: never
                  Insert: {
                           "cents"?: never,"created_at"?: string | null,"household_id"?: string | null,"obligation_id"?: string | null,"transaction_id"?: string | null
                         }
                        Update: {
                           "cents"?: never,"created_at"?: string | null,"household_id"?: string | null,"obligation_id"?: string | null,"transaction_id"?: string | null
                         }
                        Relationships: [

                  ]
                },"transaction_obligation_links_read": {
                  Row: {
                    "cents": string | null,"created_at": string,"household_id": string,"obligation_id": string,"transaction_id": string
                  }
                  ComputedFields: never
                  Insert: {
                           "cents"?: never,"created_at"?: string | null,"household_id"?: string | null,"obligation_id"?: string | null,"transaction_id"?: string | null
                         }
                        Update: {
                           "cents"?: never,"created_at"?: string | null,"household_id"?: string | null,"obligation_id"?: string | null,"transaction_id"?: string | null
                         }
                        Relationships: [

                  ]
                },"transactions_history_read": {
                  Row: {
                    "account_id": string,"canonical_id": string | null,"category_id": string | null,"cents": string | null,"civil_date": string,"confirmed_at": string | null,"confirmed_by": string | null,"created_at": string,"currency": string,"date_semantic": string,"description": string,"direction": string,"economic_type": string,"household_id": string,"id": string,"import_undone_at": string | null,"operational_member_id": string | null,"payer_id": string | null,"period": string | null,"reported_by": string,"source": string,"source_date_raw": string,"status": string,"updated_at": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                           "account_id"?: string | null,"canonical_id"?: never,"category_id"?: string | null,"cents"?: never,"civil_date"?: string | null,"confirmed_at"?: string | null,"confirmed_by"?: string | null,"created_at"?: string | null,"currency"?: string | null,"date_semantic"?: string | null,"description"?: string | null,"direction"?: string | null,"economic_type"?: string | null,"household_id"?: string | null,"id"?: string | null,"import_undone_at"?: string | null,"operational_member_id"?: string | null,"payer_id"?: string | null,"period"?: string | null,"reported_by"?: string | null,"source"?: string | null,"source_date_raw"?: string | null,"status"?: string | null,"updated_at"?: string | null,"version"?: number | null
                         }
                        Update: {
                           "account_id"?: string | null,"canonical_id"?: never,"category_id"?: string | null,"cents"?: never,"civil_date"?: string | null,"confirmed_at"?: string | null,"confirmed_by"?: string | null,"created_at"?: string | null,"currency"?: string | null,"date_semantic"?: string | null,"description"?: string | null,"direction"?: string | null,"economic_type"?: string | null,"household_id"?: string | null,"id"?: string | null,"import_undone_at"?: string | null,"operational_member_id"?: string | null,"payer_id"?: string | null,"period"?: string | null,"reported_by"?: string | null,"source"?: string | null,"source_date_raw"?: string | null,"status"?: string | null,"updated_at"?: string | null,"version"?: number | null
                         }
                        Relationships: [

                  ]
                },"transactions_read": {
                  Row: {
                    "account_id": string,"canonical_id": string | null,"category_id": string | null,"cents": string | null,"civil_date": string,"confirmed_at": string | null,"confirmed_by": string | null,"created_at": string,"currency": string,"date_semantic": string,"description": string,"direction": string,"economic_type": string,"household_id": string,"id": string,"import_undone_at": string | null,"operational_member_id": string | null,"payer_id": string | null,"period": string | null,"reported_by": string,"source": string,"source_date_raw": string,"status": string,"updated_at": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                           "account_id"?: string | null,"canonical_id"?: never,"category_id"?: string | null,"cents"?: never,"civil_date"?: string | null,"confirmed_at"?: string | null,"confirmed_by"?: string | null,"created_at"?: string | null,"currency"?: string | null,"date_semantic"?: string | null,"description"?: string | null,"direction"?: string | null,"economic_type"?: string | null,"household_id"?: string | null,"id"?: string | null,"import_undone_at"?: string | null,"operational_member_id"?: string | null,"payer_id"?: string | null,"period"?: string | null,"reported_by"?: string | null,"source"?: string | null,"source_date_raw"?: string | null,"status"?: string | null,"updated_at"?: string | null,"version"?: number | null
                         }
                        Update: {
                           "account_id"?: string | null,"canonical_id"?: never,"category_id"?: string | null,"cents"?: never,"civil_date"?: string | null,"confirmed_at"?: string | null,"confirmed_by"?: string | null,"created_at"?: string | null,"currency"?: string | null,"date_semantic"?: string | null,"description"?: string | null,"direction"?: string | null,"economic_type"?: string | null,"household_id"?: string | null,"id"?: string | null,"import_undone_at"?: string | null,"operational_member_id"?: string | null,"payer_id"?: string | null,"period"?: string | null,"reported_by"?: string | null,"source"?: string | null,"source_date_raw"?: string | null,"status"?: string | null,"updated_at"?: string | null,"version"?: number | null
                         }
                        Relationships: [

                  ]
                },"transfer_links_read": {
                  Row: {
                    "cash_effects": Json | null,"cents": string | null,"consumption_delta": string | null,"created_at": string,"created_by": string,"from_member_id": string | null,"household_id": string,"id": string,"income_delta": string | null,"incoming": Json | null,"incoming_basis": Json | null,"incoming_transaction_id": string | null,"kind": string,"needs_review": boolean | null,"outgoing": Json | null,"outgoing_basis": Json | null,"outgoing_transaction_id": string | null,"reversed_at": string | null,"state": string,"to_member_id": string | null,"updated_at": string,"version": number,"warnings": Json | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"transfer_transactions_history_read": {
                  Row: {
                    "account_id": string | null,"account_name": string,"account_type": string,"active_transfer_id": string | null,"canonical_id": string | null,"category_id": string | null,"cents": string | null,"civil_date": string | null,"confirmed_at": string | null,"confirmed_by": string | null,"created_at": string | null,"currency": string | null,"date_semantic": string | null,"description": string | null,"direction": string | null,"economic_type": string | null,"has_counterparty": boolean | null,"has_obligation": boolean | null,"has_payment": boolean | null,"household_id": string | null,"id": string | null,"import_undone_at": string | null,"merge_id": string | null,"merge_version": number | null,"needs_review": boolean | null,"obligation_id": string | null,"obligation_version": number | null,"operational_member_id": string | null,"original_cents": string | null,"original_currency": string | null,"owner_id": string | null,"ownership": string,"payer_id": string | null,"period": string | null,"period_closed": boolean | null,"reported_by": string | null,"responsibility": string | null,"review_state": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"source": string | null,"source_date_raw": string | null,"source_instant": string | null,"status": string | null,"transfer_needs_review": boolean | null,"updated_at": string | null,"version": number | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                },"transfer_transactions_read": {
                  Row: {
                    "account_id": string | null,"account_name": string,"account_type": string,"active_transfer_id": string | null,"canonical_id": string | null,"category_id": string | null,"cents": string | null,"civil_date": string | null,"confirmed_at": string | null,"confirmed_by": string | null,"created_at": string | null,"currency": string | null,"date_semantic": string | null,"description": string | null,"direction": string | null,"economic_type": string | null,"has_counterparty": boolean | null,"has_obligation": boolean | null,"has_payment": boolean | null,"household_id": string | null,"id": string | null,"import_undone_at": string | null,"merge_id": string | null,"merge_version": number | null,"needs_review": boolean | null,"obligation_id": string | null,"obligation_version": number | null,"operational_member_id": string | null,"original_cents": string | null,"original_currency": string | null,"owner_id": string | null,"ownership": string,"payer_id": string | null,"period": string | null,"period_closed": boolean | null,"reported_by": string | null,"responsibility": string | null,"review_state": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"source": string | null,"source_date_raw": string | null,"source_instant": string | null,"status": string | null,"transfer_needs_review": boolean | null,"updated_at": string | null,"version": number | null
                  }
                  ComputedFields: never
                  Relationships: [

                  ]
                }
          }
          Functions: {
            "accept_opening_balance":
{ Args: { "p_id": string,"p_key": string,"p_reason": string,"p_version": number }; Returns: Json
                           },
"accept_shared_policy":
{ Args: { "p_version": number }; Returns: undefined
                           },
"advance_recurrence_horizons":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"apply_classification_rule":
{ Args: { "p_key": string,"p_preview": Json,"p_reason": string,"p_records": Json,"p_rule_id": string,"p_version": number }; Returns: Json
                           },
"approve_payment_match_evidence":
{ Args: { "p_key": string,"p_payload": Json,"p_preview": Json,"p_reason": string }; Returns: Json
                           },
"authorize_financial_evidence":
{ Args: { "p_id": string,"p_purpose"?: string }; Returns: Json
                           },
"begin_daily_operation":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"calendar_month_day_counts":
{ Args: { "p_household": string,"p_month": string,"p_status"?: string }; Returns: {
              "due_date": string,"total": number
            }[]
                           },
"claim_financial_evidence_cleanup":
{ Args: { "p_limit"?: number }; Returns: Json
                           },
"claim_sync_job":
{ Args: { "p_job_id"?: string,"p_mode": string }; Returns: Json
                           },
"classify_transactions":
{ Args: { "p_key": string,"p_payload": Json,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"clean_operational_history":
{ Args: { "p_limit": number }; Returns: Json
                           },
"close_period":
{ Args: { "p_acceptances": Json,"p_key": string,"p_period": string,"p_reason": string,"p_stamp": string,"p_version": number }; Returns: Json
                           },
"commit_file_import_batch":
{ Args: { "p_actor_user_id": string,"p_approved": Json,"p_key": string,"p_payload": Json,"p_reason": string,"p_session_aal": string,"p_version": number }; Returns: Json
                           },
"commit_sync_batch":
{ Args: { "p_done": boolean,"p_job_id": string,"p_key": string,"p_lease_token": string,"p_next_cursor": Json,"p_payload": Json,"p_task_id": string,"p_version": number }; Returns: Json
                           },
"confirm_operational_plan":
{ Args: { "p_confirmed": boolean,"p_key": string,"p_platform": string,"p_reason": string,"p_version": number }; Returns: Json
                           },
"consume_financial_evidence_download":
{ Args: { "p_id": string,"p_token": string }; Returns: Json
                           },
"create_card_purchase_plan":
{ Args: { "p_key": string,"p_payload": Json,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"create_cash_loan":
{ Args: { "p_key": string,"p_payload": Json,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"create_category":
{ Args: { "p_key": string,"p_payload": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"create_commitment":
{ Args: { "p_key": string,"p_payload": Json,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"create_manual_account":
{ Args: { "p_key": string,"p_payload": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"create_recurrence":
{ Args: { "p_key": string,"p_payload": Json }; Returns: Json
                           },
"create_third_party_card":
{ Args: { "p_key": string,"p_payload": Json,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"defer_pluggy_calls":
{ Args: { "p_mode": string,"p_retry_after_seconds": number,"p_slot": string }; Returns: Json
                           },
"enqueue_daily_sync":
{ Args: { "p_mode": string }; Returns: Json
                           },
"finalize_financial_evidence":
{ Args: { "p_actor_user_id": string,"p_id": string,"p_key": string,"p_session_aal": string,"p_sha256": string,"p_version": number }; Returns: Json
                           },
"fingerprint_transaction_counterparties":
{ Args: { "p_connection_id": string,"p_documents": Json }; Returns: Json
                           },
"finish_daily_operation":
{ Args: { "p_run_id": string,"p_success": boolean }; Returns: Json
                           },
"finish_delete_financial_evidence":
{ Args: { "p_id": string,"p_version": number }; Returns: Json
                           },
"import_connection_batch":
{ Args: { "p_actor_user_id": string,"p_key": string,"p_payload": Json,"p_reason": string,"p_session_aal": string,"p_version": number }; Returns: Json
                           },
"issue_financial_evidence_download":
{ Args: { "p_id": string }; Returns: Json
                           },
"link_external_account":
{ Args: { "p_actor_user_id": string,"p_key": string,"p_payload": Json,"p_reason": string,"p_session_aal": string,"p_version": number }; Returns: Json
                           },
"list_cash_loan_receipts":
{ Args: { "p_page"?: number,"p_period": string }; Returns: Json
                           },
"list_couple_reimbursement_links":
{ Args: { "p_page"?: number }; Returns: Json
                           },
"list_debt_reconciliation_targets":
{ Args: { "p_page"?: number,"p_period": string }; Returns: Json
                           },
"list_financial_evidence":
{ Args: { "p_page"?: number,"p_target_id": string,"p_target_kind": string }; Returns: Json
                           },
"list_financial_report_category":
{ Args: { "p_category": string,"p_page"?: number,"p_period": string }; Returns: Json
                           },
"list_monthly_settlement_lines":
{ Args: { "p_block": string,"p_page"?: number,"p_period": string }; Returns: Json
                           },
"list_period_closure_exceptions":
{ Args: { "p_kind": string,"p_page"?: number,"p_period": string,"p_version": number }; Returns: Json
                           },
"list_purchase_funding_pending":
{ Args: { "p_page"?: number,"p_period": string }; Returns: Json
                           },
"list_reconciliation_targets":
{ Args: { "p_page"?: number,"p_period": string }; Returns: Json
                           },
"mark_duplicate_distinct":
{ Args: { "p_key": string,"p_payload": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"merge_duplicate_transactions":
{ Args: { "p_key": string,"p_payload": Json,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"observe_sync_connection":
{ Args: { "p_job_id": string,"p_lease_token": string,"p_proof": Json,"p_version": number }; Returns: Json
                           },
"pause_bank_connection":
{ Args: { "p_actor_user_id": string,"p_connection_id": string,"p_key": string,"p_reason": string,"p_session_aal": string,"p_version": number }; Returns: Json
                           },
"preview_bank_difference":
{ Args: { "p_payload": Json }; Returns: Json
                           },
"preview_bank_reconciliation":
{ Args: { "p_payload": Json }; Returns: Json
                           },
"preview_bank_reconciliation_reversal":
{ Args: { "p_payload": Json }; Returns: Json
                           },
"preview_card_bill":
{ Args: { "p_payload": Json }; Returns: Json
                           },
"preview_card_bill_adjustment":
{ Args: { "p_payload": Json }; Returns: Json
                           },
"preview_card_bill_payment":
{ Args: { "p_payload": Json }; Returns: Json
                           },
"preview_card_purchase_match":
{ Args: { "p_payload": Json }; Returns: Json
                           },
"preview_card_purchase_plan":
{ Args: { "p_payload": Json }; Returns: Json
                           },
"preview_cash_loan":
{ Args: { "p_payload": Json }; Returns: Json
                           },
"preview_classification_rule_application":
{ Args: { "p_records": Json,"p_rule_id": string }; Returns: Json
                           },
"preview_commitment":
{ Args: { "p_payload": Json }; Returns: Json
                           },
"preview_couple_reimbursement":
{ Args: { "p_id": string }; Returns: Json
                           },
"preview_couple_reimbursement_reversal":
{ Args: { "p_date": string,"p_id": string }; Returns: Json
                           },
"preview_debt_agreement":
{ Args: { "p_payload": Json }; Returns: Json
                           },
"preview_duplicate_merge":
{ Args: { "p_payload": Json }; Returns: Json
                           },
"preview_duplicate_merge_reversal":
{ Args: { "p_id": string,"p_version": number }; Returns: Json
                           },
"preview_file_import_batch":
{ Args: { "p_actor_user_id": string,"p_payload": Json,"p_session_aal": string }; Returns: Json
                           },
"preview_payment":
{ Args: { "p_payload": Json }; Returns: Json
                           },
"preview_payment_match_evidence":
{ Args: { "p_payload": Json }; Returns: Json
                           },
"preview_payment_reversal":
{ Args: { "p_date": string,"p_id": string,"p_version": number }; Returns: Json
                           },
"preview_purchase_funding":
{ Args: { "p_payload": Json }; Returns: Json
                           },
"preview_recurrence_revision":
{ Args: { "p_payload": Json }; Returns: Json
                           },
"preview_release_card_purchase_match":
{ Args: { "p_match_id": string }; Returns: Json
                           },
"preview_third_party_card":
{ Args: { "p_payload": Json }; Returns: Json
                           },
"preview_transaction_classification":
{ Args: { "p_payload": Json }; Returns: Json
                           },
"preview_transfer_link":
{ Args: { "p_payload": Json }; Returns: Json
                           },
"preview_transfer_reversal":
{ Args: { "p_id": string,"p_version": number }; Returns: Json
                           },
"preview_undo_classification_rule_application":
{ Args: { "p_id": string }; Returns: Json
                           },
"preview_undo_file_import":
{ Args: { "p_actor_user_id": string,"p_batch_id": string,"p_session_aal": string }; Returns: Json
                           },
"propose_opening_balance":
{ Args: { "p_key": string,"p_payload": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"read_bank_difference":
{ Args: { "p_obligation_id": string,"p_payment_id": string }; Returns: Json
                           },
"read_bank_reconciliation_reversal":
{ Args: { "p_payment_id": string }; Returns: Json
                           },
"read_cached_connection_refresh":
{ Args: { "p_actor_user_id": string,"p_connection_id": string,"p_key": string,"p_reason": string,"p_resume": boolean,"p_session_aal": string,"p_version": number }; Returns: Json
                           },
"read_couple_reimbursement":
{ Args: { "p_id": string }; Returns: Json
                           },
"read_debt_agreement":
{ Args: { "p_debt_id": string }; Returns: Json
                           },
"read_financial_report":
{ Args: { "p_page"?: number,"p_period": string }; Returns: Json
                           },
"read_income_basis":
{ Args: { "p_period": string,"p_projection"?: boolean }; Returns: Json
                           },
"read_monthly_plan":
{ Args: { "p_page"?: number,"p_period": string }; Returns: Json
                           },
"read_monthly_settlement":
{ Args: { "p_period": string }; Returns: Json
                           },
"read_operational_status":
{ Args: { "p_page"?: number }; Returns: Json
                           },
"read_payment_candidates":
{ Args: { "p_account_id"?: string,"p_from"?: string,"p_mode"?: string,"p_obligation_id": string,"p_page"?: number,"p_term"?: string,"p_to"?: string }; Returns: Json
                           },
"read_period_closure":
{ Args: { "p_period": string }; Returns: Json
                           },
"read_purchase_funding":
{ Args: { "p_obligation_id": string }; Returns: Json
                           },
"read_reserved_financial_export":
{ Args: { "p_actor_user_id": string,"p_reservation_id": string,"p_session_aal": string }; Returns: Json
                           },
"read_settlement_event":
{ Args: { "p_id": string }; Returns: Json
                           },
"receive_pluggy_event":
{ Args: { "p_account_external_id"?: string,"p_created_at_from"?: string,"p_event": string,"p_event_id"?: string,"p_fingerprint"?: string,"p_item_id": string,"p_mode": string,"p_resource_ids"?: (string)[],"p_slot": string }; Returns: Json
                           },
"reconnect_external_account":
{ Args: { "p_actor_user_id": string,"p_key": string,"p_payload": Json,"p_reason": string,"p_session_aal": string,"p_version": number }; Returns: Json
                           },
"record_bank_difference":
{ Args: { "p_key": string,"p_payload": Json,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"record_bank_reconciliation":
{ Args: { "p_key": string,"p_payload": Json,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"record_bank_reconciliation_reversal":
{ Args: { "p_key": string,"p_payload": Json,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"record_card_bill_adjustment":
{ Args: { "p_key": string,"p_payload": Json,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"record_card_bill_payment":
{ Args: { "p_key": string,"p_payload": Json,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"record_couple_reimbursement":
{ Args: { "p_excess": string,"p_id": string,"p_key": string,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"record_debt_agreement":
{ Args: { "p_key": string,"p_payload": Json,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"record_manual_entry":
{ Args: { "p_key": string,"p_payload": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"record_payment":
{ Args: { "p_key": string,"p_payload": Json,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"record_purchase_funding":
{ Args: { "p_key": string,"p_payload": Json,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"refresh_bank_connection":
{ Args: { "p_actor_user_id": string,"p_key": string,"p_payload": Json,"p_reason": string,"p_resume"?: boolean,"p_session_aal": string,"p_version": number }; Returns: Json
                           },
"register_bank_connection":
{ Args: { "p_actor_user_id": string,"p_key": string,"p_payload": Json,"p_reason": string,"p_session_aal": string,"p_version": number }; Returns: Json
                           },
"release_card_purchase_match":
{ Args: { "p_key": string,"p_match_id": string,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"release_sync_job":
{ Args: { "p_error_code"?: string,"p_job_id": string,"p_lease_token": string,"p_retry_after_seconds"?: number,"p_version": number }; Returns: Json
                           },
"reopen_period":
{ Args: { "p_key": string,"p_period": string,"p_reason": string,"p_version": number }; Returns: Json
                           },
"report_occurrence_payment":
{ Args: { "p_cents": string,"p_id": string,"p_key": string,"p_paid_on": string,"p_reason": string,"p_version": number }; Returns: Json
                           },
"request_connection_sync":
{ Args: { "p_actor_user_id": string,"p_connection_id": string,"p_from"?: string,"p_key": string,"p_session_aal": string,"p_to"?: string,"p_version": number }; Returns: Json
                           },
"request_delete_financial_evidence":
{ Args: { "p_confirmed": boolean,"p_id": string,"p_key": string,"p_reason": string,"p_version": number }; Returns: Json
                           },
"reserve_financial_evidence":
{ Args: { "p_key": string,"p_payload": Json }; Returns: Json
                           },
"reserve_financial_export":
{ Args: { "p_cursor"?: Json,"p_filters": Json }; Returns: Json
                           },
"reserve_pluggy_call":
{ Args: { "p_daily_limit": number,"p_job_id"?: string,"p_lease_token"?: string,"p_mode": string,"p_slot": string,"p_version"?: number }; Returns: Json
                           },
"resume_sync_job":
{ Args: { "p_actor_user_id": string,"p_job_id": string,"p_key": string,"p_session_aal": string,"p_version": number }; Returns: Json
                           },
"reverse_couple_reimbursement":
{ Args: { "p_date": string,"p_id": string,"p_key": string,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"reverse_duplicate_merge":
{ Args: { "p_id": string,"p_key": string,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"reverse_opening_balance":
{ Args: { "p_date": string,"p_id": string,"p_key": string,"p_reason": string,"p_version": number }; Returns: Json
                           },
"reverse_payment":
{ Args: { "p_date": string,"p_id": string,"p_key": string,"p_preview"?: Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"reverse_transfer_link":
{ Args: { "p_id": string,"p_key": string,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"save_card_bill":
{ Args: { "p_key": string,"p_payload": Json,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"save_card_purchase_match":
{ Args: { "p_key": string,"p_payload": Json,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"save_classification_rule":
{ Args: { "p_id"?: string,"p_key": string,"p_payload": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"save_monthly_plan_entry":
{ Args: { "p_key": string,"p_payload": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"save_onboarding":
{ Args: { "p_cutoff"?: string,"p_income"?: string,"p_key"?: string,"p_name": string,"p_period"?: string,"p_step"?: string,"p_version"?: number }; Returns: Json
                           },
"save_recurrence_revision":
{ Args: { "p_key": string,"p_payload": Json,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"save_transfer_link":
{ Args: { "p_key": string,"p_payload": Json,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"set_category_archived":
{ Args: { "p_archived": boolean,"p_id": string,"p_key": string,"p_reason": string,"p_version": number }; Returns: Json
                           },
"set_classification_rule_active":
{ Args: { "p_active": boolean,"p_id": string,"p_key": string,"p_reason": string,"p_version": number }; Returns: Json
                           },
"set_income_period":
{ Args: { "p_cents": string,"p_confirmed"?: boolean,"p_key": string,"p_member": string,"p_period": string,"p_reason": string,"p_version": number }; Returns: Json
                           },
"set_recurrence_charge":
{ Args: { "p_cents": string,"p_id": string,"p_key": string,"p_period": string,"p_reason": string,"p_version": number }; Returns: Json
                           },
"undo_classification_rule_application":
{ Args: { "p_id": string,"p_key": string,"p_preview": Json,"p_reason": string,"p_version": number }; Returns: Json
                           },
"undo_file_import":
{ Args: { "p_actor_user_id": string,"p_approved": Json,"p_batch_id": string,"p_key": string,"p_reason": string,"p_session_aal": string,"p_version": number }; Returns: Json
                           },
"update_household_name":
{ Args: { "p_key": string,"p_name": string,"p_reason": string,"p_reverses"?: string,"p_version": number }; Returns: Json
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "public": {
          Enums: {

          }
        }
} as const
