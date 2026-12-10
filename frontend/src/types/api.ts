export type RoleName =
  | "network_admin"
  | "hospital_admin"
  | "pharmacist"
  | "supply_chain_manager";

export type SeverityLevel = "critical" | "high" | "moderate" | "low";

export type NavSection =
  | "overview"
  | "inventory"
  | "shortages"
  | "transfers"
  | "more";

export type MoreSubSection =
  | "procurement"
  | "reports"
  | "alerts"
  | "network"
  | "admin"
  | "settings";

export interface UserProfile {
  id: string;
  username: string;
  full_name: string;
  email: string;
  role: RoleName;
  role_label: string;
  facility_id: string | null;
  facility_name: string | null;
  is_demo_account: boolean;
  permissions: string[];
}

export interface DemoAccountInfo {
  username: string;
  full_name: string;
  role: RoleName;
  role_label: string;
  facility_id: string | null;
  facility_name: string | null;
  demo_password: string;
  description: string;
}

export interface DecisionCard {
  what_is_happening: string;
  affected_entity: string;
  why_it_matters: string;
  supporting_evidence: string;
  recommended_action: string;
  expected_benefit: string;
  risks_and_constraints: string;
  confidence_summary: string;
  if_no_action: string;
}

export interface RiskItem {
  facility_id: string;
  facility_name: string;
  facility_type: string;
  city: string;
  state: string;
  region: string;
  equity_weight: number;
  has_cold_chain: boolean;
  medicine_id: string;
  medicine_code: string;
  medicine_name: string;
  category: string;
  unit: string;
  essentiality: string;
  requires_cold_chain: boolean;
  unit_cost_inr: number;
  current_stock: number;
  shelf_stock?: number;
  usable_before_expiry_stock?: number;
  expiring_excess_stock?: number;
  expired_quarantined_stock?: number;
  earliest_expiry: string | null;
  avg_daily_demand: number;
  naive_avg_daily_demand?: number;
  hidden_demand_uplift?: number;
  censored_days_detected?: number;
  censored_demand_corrected?: boolean;
  predicted_consumption: number;
  expected_replenishment: number;
  open_po_total: number;
  supplier_lead_time_days: number;
  safety_stock: number;
  lead_time_demand: number;
  reorder_point: number;
  projected_remaining_stock: number;
  days_remaining: number;
  predicted_shortage_date: string | null;
  supply_status: string;
  recommended_action: string;
  plain_explanation: string;
  severity: SeverityLevel;
  contributing_factors: string[];
  forecast_model: string;
  forecast_metrics: { mae: number; rmse: number; wape: number };
  baselines: { model: string; mae: number; rmse: number; wape: number }[];
  daily_forecast: number[];
  forecast_dates: string[];
  confidence_score: number;
  confidence_level: "High" | "Medium" | "Low";
  confidence_reasons: string[];
  spike_detected: boolean;
  decision_card: DecisionCard;
}

export interface SafetyEndpointMetrics {
  before_stock: number;
  after_stock: number;
  before_days: number;
  after_days: number;
  before_risk: SeverityLevel;
  after_risk: SeverityLevel;
  before_status?: "CRITICAL" | "LOW" | "MODERATE" | "HIGH";
  after_status?: "CRITICAL" | "LOW" | "MODERATE" | "HIGH";
  safety_stock?: number;
  min_reserve?: number;
  keeps_min_reserve?: boolean;
}

export interface SafetyAssessment {
  passed: boolean;
  shortage_shifted: boolean;
  summary: string;
  sender: SafetyEndpointMetrics;
  receiver: SafetyEndpointMetrics;
  logistics: {
    vehicle_type: string;
    vehicle_capacity_units: number;
    vehicle_utilization_pct: number;
    cold_chain_verified: boolean;
    travel_time_ok: boolean;
    vehicle_capacity_ok: boolean;
    expiry_ok: boolean;
  };
}

export interface ActionOption {
  action_type: "transfer" | "urgent_purchase" | "substitute" | "wait";
  label: string;
  feasible: boolean;
  recommended: boolean;
  source_detail: string;
  donor_facility_id?: string;
  substitute_medicine_id?: string;
  substitute_medicine_name?: string;
  arrival_time_hours: number | null;
  arrival_time_label: string;
  estimated_cost_inr: number;
  units_covered: number;
  remaining_risk: string;
  remaining_risk_detail: string;
  requires_pharmacist_approval: boolean;
}

export interface ActionComparisonResponse {
  facility_id: string;
  facility_name: string;
  medicine_id: string;
  medicine_name: string;
  unit: string;
  current_stock: number;
  needed_quantity: number;
  horizon_days: number;
  options: ActionOption[];
}

export interface RedistributionProposal {
  id: string;
  medicine_id: string;
  medicine_name: string;
  unit: string;
  unit_cost_inr?: number;
  donor_facility_id: string;
  donor_facility_name: string;
  recipient_facility_id: string;
  recipient_facility_name: string;
  recipient_severity?: SeverityLevel;
  batch_id: string;
  batch_number: string;
  expiry_date: string | null;
  days_to_expiry: number | null;
  proposed_quantity: number;
  donor_available_before: number;
  donor_safety_stock: number;
  donor_surplus?: number;
  recipient_available_before: number;
  recipient_safety_stock?: number;
  recipient_shortage_qty: number;
  in_transit_qty?: number;
  distance_km: number;
  estimated_transport_hours: number;
  estimated_transport_cost_inr: number;
  priority_score: number;
  equity_score: number;
  explanation: string;
  constraints: { rule: string; passed: boolean; detail: string }[];
  safety_assessment?: SafetyAssessment;
  auto_approval_eligible: boolean;
  auto_approval_reason: string;
  status: "pending" | "approved" | "auto_approved" | "in_transit" | "completed" | "rejected" | "cancelled";
  created_by: string;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  completed_at?: string | null;
  created_at: string;
  is_demo_scenario: boolean;
}

export interface CompletedTransferBreakdownItem {
  transfer_id: string;
  medicine_name: string;
  quantity_transferred: number;
  unit: string;
  donor_facility_name: string;
  recipient_facility_name: string;
  expiry_value_saved_inr: number;
  emergency_premium_avoided_inr: number;
  value_saved_inr: number;
  transport_cost_inr: number;
  net_savings_inr: number;
  executed_at: string;
}

export interface ImpactMetrics {
  completed_impact: {
    simulated_transfers_completed: number;
    simulated_stockout_incidents_mitigated: number;
    units_redistributed: number;
    expiry_wastage_avoided_units: number;
    expiry_value_saved_inr: number;
    emergency_procurement_premium_avoided_inr: number;
    medicine_value_redistributed_inr: number;
    estimated_transport_cost_inr: number;
    net_simulated_savings_inr: number;
    redistribution_value_to_cost_ratio: number;
  };
  potential_impact: {
    active_proposals_count: number;
    potential_units_to_redistribute: number;
    potential_medicine_value_inr: number;
    potential_expiry_rescue_units: number;
    potential_expiry_value_saved_inr: number;
  };
  completed_transfers_breakdown?: CompletedTransferBreakdownItem[];
  formulas: Record<string, string>;
}

export interface AlertItem {
  id: string;
  category: string;
  severity: SeverityLevel;
  facility_id: string | null;
  medicine_id: string | null;
  title: string;
  message: string;
  status: "active" | "acknowledged" | "resolved";
  created_at: string;
}

export interface DemoTourFocus {
  step: number;
  targetFacilityId: string;
  targetMedicineId: string;
  donorFacilityId: string;
  proposalId?: string | null;
}

export interface DemoStatus {
  is_active: boolean;
  current_step: number;
  steps: { step: number; title: string; description: string }[];
  target_facility_id: string;
  target_medicine_id: string;
  donor_facility_id: string;
  target_status?: RiskItem | null;
  donor_status?: RiskItem | null;
  proposal?: RedistributionProposal | null;
  emergency_auto_approval?: boolean;
  impact?: ImpactMetrics;
  synthetic_disclaimer: string;
}

export interface DashboardRiskSummaryItem {
  facility_id: string;
  facility_name: string;
  short_facility_name: string;
  city: string;
  region: string;
  medicine_id: string;
  medicine_name: string;
  unit: string;
  current_stock: number;
  safety_stock: number;
  reorder_point: number;
  avg_daily_demand: number;
  predicted_consumption: number;
  projected_remaining_stock: number;
  days_remaining: number;
  predicted_shortage_date: string | null;
  supplier_lead_time_days: number;
  supply_status: string;
  severity: SeverityLevel;
  deficit_to_safety: number;
  recommended_action: string;
  plain_explanation: string;
}

export interface DashboardRedistributionItem {
  id: string;
  is_persisted: boolean;
  status: "pending" | "approved" | "auto_approved" | "in_transit" | "recommended";
  medicine_id: string;
  medicine_name: string;
  unit: string;
  quantity: number;
  from_facility_id: string;
  from_facility_name: string;
  from_short_name: string;
  donor_available_before: number;
  donor_safety_stock: number;
  donor_keeps_safe_reserve: boolean;
  to_facility_id: string;
  to_facility_name: string;
  to_short_name: string;
  recipient_severity: SeverityLevel;
  recipient_days_remaining: number | null;
  distance_km: number;
  estimated_transport_hours: number;
  estimated_transport_cost_inr: number;
  batch_number: string;
  days_to_expiry: number | null;
  safety_assessment?: SafetyAssessment | null;
  explanation: string;
}

export interface DashboardAIBrief {
  needs_immediate_attention: boolean;
  urgency_level: "immediate_action" | "watch_advised" | "all_clear";
  verdict_headline: string;
  shortages_now_and_upcoming: string;
  inventory_status_summary: string;
  redistribution_guidance: string;
  top_actions: string[];
  mode: string;
}

