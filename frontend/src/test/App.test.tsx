import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { invalidateApiCache } from "../lib/api";
import App from "../App";
import { AuthProvider } from "../context/AuthContext";
import { MediFlowCopilot } from "../components/copilot/MediFlowCopilot";
import { NetworkMap, type NetworkNode } from "../components/map/NetworkMap";
import { CapsuleLoader } from "../components/ui/CapsuleLoader";
import { MarkdownText } from "../components/ui/MarkdownText";
import { SeverityBadge, StatusPill } from "../components/ui/Primitives";
import { I18nProvider } from "../i18n";
import { AlertCard } from "../components/ui/AlertCard";
import { calculateMinReserve, evaluateTransferSafety, getStockStatus } from "../lib/inventoryRules";
import { formatIndianDate, formatINR, formatQty, formatShelfLife } from "../lib/utils";

const mockOverview = {
  horizon_days: 7,
  role_scope: "network",
  network_health: {
    health_score: 96.4,
    facilities_monitored: 24,
    shortage_alerts: 12,
    medicines_needing_attention: 9,
    pending_transfers: 2,
  },
  facility_health_summary: {
    healthy: 15,
    needs_attention: 5,
    critical: 4,
    facilities: [
      {
        facility_id: "FAC-PAT-02",
        facility_name: "Barh Block PHC (Synthetic) - Patna Rural",
        facility_type: "PHC",
        city: "Barh",
        critical: 1,
        high: 0,
        status: "critical",
      },
    ],
  },
  priority_actions: [
    {
      id: "act-1",
      type: "stockout_risk",
      severity: "critical",
      affected_medicine: "Amoxicillin 500mg Capsule",
      affected_facility: "Barh Block PHC",
      title: "Amoxicillin 500mg Capsule running low",
      detail: "Current stock covers about 2 days while delivery takes 3 days.",
      recommended_action: "Review transfer or order replenishment",
      target_section: "transfers",
    },
  ],
  recent_activity: [],
  impact: {
    completed_impact: {
      simulated_transfers_completed: 1,
      simulated_stockout_incidents_mitigated: 1,
      units_redistributed: 120,
      expiry_wastage_avoided_units: 0,
      expiry_value_saved_inr: 0,
      emergency_procurement_premium_avoided_inr: 3168,
      medicine_value_redistributed_inr: 5760,
      estimated_transport_cost_inr: 0,
      net_simulated_savings_inr: 3168,
      redistribution_value_to_cost_ratio: 1.6,
    },
    potential_impact: { active_proposals_count: 0, potential_units_to_redistribute: 0, potential_medicine_value_inr: 0, potential_expiry_rescue_units: 0, potential_expiry_value_saved_inr: 0 },
    formulas: { net_simulated_savings: "Expiry Value Saved + Emergency Procurement Premium Avoided − Estimated Transport Cost." },
  },
};

const mockExpiry = {
  within_30_days_count: 3,
  within_30_days_value_at_risk_inr: 125000,
  transferable_batches_count: 2,
  batches: [
    {
      batch_id: "BAT-0010",
      batch_number: "IN-ABX1-0010",
      facility_id: "FAC-HYD-DEP",
      facility_name: "Deccan Central Supply Depot (Synthetic) - Hyderabad",
      city: "Hyderabad",
      medicine_id: "MED-AMOX-500",
      medicine_name: "Amoxicillin 500mg Capsule",
      unit: "capsules",
      unit_cost_inr: 4.2,
      quantity_available: 400,
      avg_daily_demand: 5,
      expiry_date: "2026-12-20",
      days_to_expiry: 14,
      urgency: "critical",
      expected_local_usage_before_expiry: 70,
      at_risk_wastage_units: 330,
      at_risk_value_inr: 1386,
      potential_rescue_units: 250,
      potential_value_saved_inr: 1050,
      recommended_action: "Review transfer",
      recommended_recipient: {
        facility_id: "FAC-VJA-01",
        facility_name: "Krishna Valley CHC",
        distance_km: 270,
        recipient_days_remaining: 4,
        feasible_rescue_qty: 250,
      },
      potential_recipients: [
        {
          facility_id: "FAC-VJA-01",
          facility_name: "Krishna Valley CHC",
          distance_km: 270,
          recipient_days_remaining: 4,
          feasible_rescue_qty: 250,
        },
      ],
      fefo_explanation: "Expires in 14 days; 330 capsules exceed local demand.",
      safety_constraints: ["Source safety reserve protected."],
    },
  ],
};

describe("MediSync AI Direct Entry, Formatting & 5-Section UX", () => {
  beforeEach(() => {
    invalidateApiCache();
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it("coalesces session bootstrap under React StrictMode to one demo login request", async () => {
    const testUser = {
      id: "usr-admin-01",
      username: "admin_ananya",
      full_name: "Dr. Ananya Sharma",
      email: "ananya@medisync.demo",
      role: "network_admin",
      role_label: "Network Administrator",
      facility_id: null,
      facility_name: null,
      is_demo_account: true,
      permissions: ["overview:read"],
    };
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => ({
      ok: true,
      json: async () => ({ access_token: "strict-mode-token", user: testUser }),
    }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      <StrictMode>
        <AuthProvider><div>Session probe</div></AuthProvider>
      </StrictMode>
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/auth/demo-login");
  });

  it("formats Indian Rupees, DD MMM YYYY dates, shelf life, and understandable medicine quantities", () => {
    expect(formatINR(125000)).toBe("₹1,25,000");
    expect(formatINR(4473.27, true)).toBe("₹4,473.27");
    expect(formatIndianDate("2026-12-06")).toBe("06 Dec 2026");
    expect(formatShelfLife(12)).toBe("Expires in 12 days");
    expect(formatQty(228.7, "tablets")).toBe("229 tablets");
  });

  it("enters Overview directly without login screen, renders 4 KPIs, Expiry & Waste Prevention, i18n, and offline fallback", async () => {
    let failNetwork = false;
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      if (failNetwork) throw new TypeError("NetworkError");
      const url = String(input);
      if (url.includes("/api/auth/demo-login")) {
        return {
          ok: true,
          json: async () => ({
            access_token: "test-jwt",
            user: {
              id: "usr-admin-01",
              username: "admin_ananya",
              full_name: "Dr. Ananya Sharma",
              email: "ananya@medisync.demo",
              role: "network_admin",
              role_label: "Network Administrator",
              facility_id: null,
              facility_name: null,
              is_demo_account: true,
              permissions: ["overview:read", "inventory:read", "demo:control", "admin:auto_approval"],
            },
          }),
        };
      }
      if (url.includes("/api/overview")) return { ok: true, json: async () => mockOverview };
      if (url.includes("/api/alerts")) return { ok: true, json: async () => [] };
      if (url.includes("/api/procurement/recommendations")) return { ok: true, json: async () => ({ recommendations: [] }) };
      if (url.includes("/api/network/topology")) return { ok: true, json: async () => ({ nodes: [], links: [], synthetic_coordinate_notice: "" }) };
      if (url.includes("/api/admin/settings")) return { ok: true, json: async () => ({ emergency_auto_approval: false, auto_approval_max_units: 800, min_transfer_shelf_life_days: 14, forecast_default_horizon: 7, equity_priority_weight: 0.35, safety_boundary: "" }) };
      if (url.includes("/api/auth/permissions")) return { ok: true, json: async () => ({ roles: {} }) };
      if (url.includes("/api/admin/audit")) return { ok: true, json: async () => ({ items: [] }) };
      if (url.includes("/api/admin/users")) return { ok: true, json: async () => [] };
      if (url.includes("/api/inventory/balances")) return { ok: true, json: async () => ({ total: 0, items: [] }) };
      if (url.includes("/api/inventory/batches")) return { ok: true, json: async () => ({ total: 0, items: [] }) };
      if (url.includes("/api/inventory/movements")) return { ok: true, json: async () => [] };
      if (url.includes("/api/inventory/data-quality")) return { ok: true, json: async () => ({ score: 95, open_count: 0, issues: [] }) };
      if (url.includes("/api/procurement/expiry-rescue")) return { ok: true, json: async () => mockExpiry };
      if (url.includes("/api/simulations/run")) {
        return {
          ok: true,
          json: async () => ({
            summary: { newly_escalated_to_high_critical: 1, baseline_counts: { critical: 2, high: 3 }, simulated_counts: { critical: 3, high: 4 } },
            changed_items: [],
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch;

    render(<App />);

    // Directly lands on Overview with no login gate
    await waitFor(() => {
      expect(screen.getByText(/Here's what needs your attention today/i)).toBeInTheDocument();
      expect(screen.getByText("Healthcare facilities monitored")).toBeInTheDocument();
      expect(screen.getByText("Medicine shortage alerts")).toBeInTheDocument();
      expect(screen.getByText("Medicines needing attention")).toBeInTheDocument();
      expect(screen.getByText("Pending transfer opportunities")).toBeInTheDocument();
    });

    // Switch language via More -> Settings -> verifies Hindi & Telugu
    const moreBtns = screen.getAllByRole("button", { name: /^More$/i });
    fireEvent.click(moreBtns[0]);
    const settingsTile = await waitFor(() => screen.getByRole("button", { name: /Settings/i }));
    fireEvent.click(settingsTile);
    const langSelect = await waitFor(() => screen.getByLabelText("Language"));
    fireEvent.change(langSelect, { target: { value: "hi" } });
    expect(screen.getByText("भाषा")).toBeInTheDocument();
    expect(screen.getByText("डार्क थीम पर जाएँ")).toBeInTheDocument();
    expect(screen.getByText("पूर्वानुमान अवधि")).toBeInTheDocument();

    fireEvent.change(langSelect, { target: { value: "te" } });
    expect(screen.getByText("భాష")).toBeInTheDocument();
    expect(screen.getByText("డార్క్ థీమ్‌కు మారండి")).toBeInTheDocument();
    expect(screen.getByText("అంచనా వ్యవధి")).toBeInTheDocument();

    fireEvent.change(langSelect, { target: { value: "en" } });

    // Navigate to Inventory -> Expiry & Waste Prevention
    const invBtns = screen.getAllByRole("button", { name: /^Inventory$/i });
    fireEvent.click(invBtns[0]);
    await waitFor(() => screen.getByText("Expiry & Waste Prevention"));
    fireEvent.click(screen.getByText("Expiry & Waste Prevention"));

    await waitFor(() => {
      expect(screen.getByText("Batches expiring within 30 days")).toBeInTheDocument();
      expect(screen.getByText("Estimated inventory value at risk")).toBeInTheDocument();
      expect(screen.getByText("₹1,25,000.00")).toBeInTheDocument();
      expect(screen.getByText("20 Dec 2026")).toBeInTheDocument();
      expect(screen.getByText("Expires in 14 days")).toBeInTheDocument();
      expect(screen.getByText("Review transfer")).toBeInTheDocument();
    });

    // Click batch row to open detail panel
    fireEvent.click(screen.getByText("IN-ABX1-0010"));
    await waitFor(() => {
      expect(screen.getByText(/Batch Rescue Details/i)).toBeInTheDocument();
      expect(screen.getByText(/Why this batch is prioritized/i)).toBeInTheDocument();
    });

    // Return to Overview and verify offline fallback banner
    const ovBtns = screen.getAllByRole("button", { name: /^Overview$/i });
    fireEvent.click(ovBtns[0]);
    await waitFor(() => screen.getByRole("button", { name: /Refresh/i }));
    failNetwork = true;
    fireEvent.click(screen.getByRole("button", { name: /Refresh/i }));
    await waitFor(() => {
      expect(screen.getByText(/Offline \/ Cached View/i)).toBeInTheDocument();
    });
  });

  it("toggles MediFlow Copilot full screen mode with button and Escape key while preserving chat", async () => {
    const longAnswer = "Inventory evidence. ".repeat(140);
    window.localStorage.setItem("medisync_ai_copilot_messages_v1:guest", JSON.stringify([
      { role: "assistant", text: longAnswer },
    ]));
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        question: "Show medicines with critical stockout risk.",
        intent: "stockout_risk",
        horizon_days: 7,
        answer: "2 critical medicines detected across monitored facilities.",
        mode: "deterministic",
        citations: [{ medicine_id: "MED-AMOX-500" }],
        suggested_prompts: [],
        disclaimer: "Synthetic data.",
      }),
    }) as unknown as typeof fetch;

    const { unmount } = render(<MediFlowCopilot horizonDays={7} />);

    expect(screen.queryByText(/Supply intelligence active/i)).not.toBeInTheDocument();

    const copilot = screen.getByTestId("mediflow-copilot");
    expect(copilot).not.toHaveAttribute("role", "dialog");
    expect(copilot.className).not.toContain("fixed inset-0");

    // Enter full screen
    const enterBtn = screen.getByRole("button", { name: /^Full screen$/i });
    fireEvent.click(enterBtn);

    expect(copilot).toHaveAttribute("role", "dialog");
    expect(copilot.className).toContain("fixed inset-0");
    expect(document.body.style.overflow).toBe("hidden");

    // Ask a question while in full screen
    const input = screen.getByPlaceholderText(/Ask MediFlow Copilot/i);
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "Show medicines with critical stockout risk." } });
    fireEvent.click(screen.getByRole("button", { name: /^Ask$/i }));

    await waitFor(() => {
      expect(screen.getByText("2 critical medicines detected across monitored facilities.")).toBeInTheDocument();
    });

    const [, request] = vi.mocked(fetch).mock.calls[0];
    expect(JSON.parse(request!.body as string).history[0].text).toBe(longAnswer.slice(0, 2000));

    // Exit via Escape key
    fireEvent.keyDown(window, { key: "Escape" });
    expect(copilot).not.toHaveAttribute("role", "dialog");
    expect(document.body.style.overflow).toBe("");
    expect(enterBtn).toHaveFocus();

    // Re-enter and exit via Exit full screen button
    fireEvent.click(screen.getByRole("button", { name: /^Full screen$/i }));
    expect(copilot).toHaveAttribute("role", "dialog");
    fireEvent.click(screen.getByRole("button", { name: /Exit full screen/i }));
    expect(copilot).not.toHaveAttribute("role", "dialog");
    expect(screen.queryByRole("button", { name: /Configure API Keys/i })).not.toBeInTheDocument();

    // Unmount and remount (simulates switching tabs and returning) -> history must persist
    unmount();
    render(<MediFlowCopilot horizonDays={7} />);
    expect(screen.getByText("Show medicines with critical stockout risk.", { selector: "pre" })).toBeInTheDocument();
    expect(screen.getByText("2 critical medicines detected across monitored facilities.")).toBeInTheDocument();

    // Clear button resets persisted history
    fireEvent.click(screen.getByRole("button", { name: /Clear chat history/i }));
    expect(screen.queryByText("2 critical medicines detected across monitored facilities.")).not.toBeInTheDocument();
  });

  it("renders CapsuleLoader in md and sm variants with label text", () => {
    const { rerender } = render(<CapsuleLoader text="Loading MediSync AI..." />);
    const mdLoader = screen.getByTestId("capsule-loader");
    expect(mdLoader).toBeInTheDocument();
    expect(screen.getByText("Loading MediSync AI...")).toBeInTheDocument();

    rerender(<CapsuleLoader size="sm" text="Refreshing" />);
    const smLoader = screen.getByTestId("capsule-loader-sm");
    expect(smLoader).toBeInTheDocument();
    expect(screen.getByText("Refreshing")).toBeInTheDocument();
  });

  it("displays AI immediate attention brief, shortage split, low inventory watch, and facility-to-facility redistribution on Overview", async () => {
    const richOverview = {
      ...mockOverview,
      immediate_attention: {
        needs_immediate_attention: true,
        urgency_level: "immediate_action",
        headline: "Immediate Attention Required: 1 medicine shortage active now & 1 predicted within 7 days",
        summary: "1 facility-medicine pair has <= 2.5 days left; 1 safe transfer ready.",
        counts: {
          active_shortages_now: 1,
          upcoming_shortages_soon: 1,
          low_inventory_count: 2,
          near_expiry_count: 1,
          ready_redistribution_count: 1,
        },
      },
      shortage_outlook: {
        horizon_days: 7,
        immediate_shortages: [
          {
            facility_id: "FAC-PAT-02",
            facility_name: "Barh Block PHC (Synthetic) - Patna Rural",
            short_facility_name: "Barh Block PHC",
            city: "Barh",
            region: "East",
            medicine_id: "MED-AMOX-500",
            medicine_name: "Amoxicillin 500mg Capsule",
            unit: "capsules",
            current_stock: 17,
            safety_stock: 30,
            reorder_point: 55,
            avg_daily_demand: 10.5,
            predicted_consumption: 74,
            projected_remaining_stock: -57,
            days_remaining: 1.6,
            predicted_shortage_date: "2026-12-09",
            supplier_lead_time_days: 4,
            supply_status: "Critical",
            severity: "critical",
            deficit_to_safety: 13,
            recommended_action: "Arrange transfer",
            plain_explanation: "17 capsules cover ~2 days.",
          },
        ],
        upcoming_shortages: [
          {
            facility_id: "FAC-VJA-01",
            facility_name: "Krishna Valley CHC (Synthetic) - Vijayawada",
            short_facility_name: "Krishna Valley CHC",
            city: "Vijayawada",
            region: "South",
            medicine_id: "MED-CEFT-1G",
            medicine_name: "Ceftriaxone 1g Injection",
            unit: "vials",
            current_stock: 170,
            safety_stock: 190,
            reorder_point: 350,
            avg_daily_demand: 55,
            predicted_consumption: 385,
            projected_remaining_stock: -215,
            days_remaining: 3.1,
            predicted_shortage_date: "2026-12-10",
            supplier_lead_time_days: 4,
            supply_status: "Low",
            severity: "high",
            deficit_to_safety: 20,
            recommended_action: "Arrange transfer",
            plain_explanation: "170 vials cover ~3 days.",
          },
        ],
      },
      low_inventory_summary: {
        total_low_positions: 2,
        critical: 1,
        low: 1,
        watch: 0,
        healthy: 22,
        total_monitored: 24,
        items: [
          {
            facility_id: "FAC-PAT-02",
            facility_name: "Barh Block PHC (Synthetic) - Patna Rural",
            short_facility_name: "Barh Block PHC",
            city: "Barh",
            region: "East",
            medicine_id: "MED-AMOX-500",
            medicine_name: "Amoxicillin 500mg Capsule",
            unit: "capsules",
            current_stock: 17,
            safety_stock: 30,
            reorder_point: 55,
            avg_daily_demand: 10.5,
            predicted_consumption: 74,
            projected_remaining_stock: -57,
            days_remaining: 1.6,
            predicted_shortage_date: "2026-12-09",
            supplier_lead_time_days: 4,
            supply_status: "Critical",
            severity: "critical",
            deficit_to_safety: 13,
            recommended_action: "Arrange transfer",
            plain_explanation: "17 capsules cover ~2 days.",
          },
        ],
      },
      redistribution_plan: [
        {
          id: "PROP-TEST-1",
          is_persisted: true,
          status: "pending",
          medicine_id: "MED-AMOX-500",
          medicine_name: "Amoxicillin 500mg Capsule",
          unit: "capsules",
          quantity: 62,
          from_facility_id: "FAC-KOL-01",
          from_facility_name: "Hooghly Medical Centre (Synthetic) - Kolkata",
          from_short_name: "Hooghly Medical Centre",
          donor_available_before: 420,
          donor_safety_stock: 94,
          donor_keeps_safe_reserve: true,
          to_facility_id: "FAC-PAT-02",
          to_facility_name: "Barh Block PHC (Synthetic) - Patna Rural",
          to_short_name: "Barh Block PHC",
          recipient_severity: "critical",
          recipient_days_remaining: 1.6,
          distance_km: 520,
          estimated_transport_hours: 12.3,
          estimated_transport_cost_inr: 6000,
          batch_number: "IN-ABX-01",
          days_to_expiry: 25,
          explanation: "Move 62 capsules from Hooghly Medical Centre to Barh Block PHC.",
        },
      ],
      ai_brief: {
        needs_immediate_attention: true,
        urgency_level: "immediate_action",
        verdict_headline: "Immediate Attention Required: 1 medicine shortage active now & 1 predicted within 7 days",
        shortages_now_and_upcoming: "YES — 1 critical shortage active now at Barh Block PHC.",
        inventory_status_summary: "YES — Inventory is low across 2 positions.",
        redistribution_guidance: "Send 62 capsules of Amoxicillin 500mg Capsule from Hooghly Medical Centre to Barh Block PHC.",
        top_actions: ["Approve transfer of 62 capsules to Barh Block PHC."],
        mode: "deterministic_grounded",
      },
    };

    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/demo-login")) {
        return {
          ok: true,
          json: async () => ({
            access_token: "test-jwt",
            user: {
              id: "usr-admin-01",
              username: "admin_ananya",
              full_name: "Dr. Ananya Sharma",
              email: "ananya@medisync.demo",
              role: "network_admin",
              role_label: "Network Administrator",
              facility_id: null,
              facility_name: null,
              is_demo_account: true,
              permissions: ["overview:read", "redistribution:approve", "redistribution:execute", "redistribution:create"],
            },
          }),
        };
      }
      if (url.includes("/api/overview/ai-brief")) {
        return {
          ok: true,
          json: async () => ({
            ...richOverview.ai_brief,
            mode: "gemini_grounded",
          }),
        };
      }
      if (url.includes("/api/overview")) return { ok: true, json: async () => richOverview };
      if (url.includes("/api/alerts")) return { ok: true, json: async () => [] };
      if (url.includes("/api/copilot/query")) {
        return {
          ok: true,
          json: async () => ({
            answer: "Transfer 62 capsules of Amoxicillin 500mg Capsule from Hooghly Medical Centre to Barh Block PHC.",
            mode: "gemini_grounded",
          }),
        };
      }
      if (url.includes("/api/simulations/run")) {
        return {
          ok: true,
          json: async () => ({
            summary: { newly_escalated_to_high_critical: 1, baseline_counts: { critical: 2, high: 3 }, simulated_counts: { critical: 3, high: 4 } },
            changed_items: [],
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch;

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("ai-command-brief")).toBeInTheDocument();
      expect(
        screen.getByText(/YES — 1 critical shortage active now at Barh Block PHC/i)
      ).toBeInTheDocument();
    });

    // Default Low Stock (2) tab -> Low Stock Alerts header & sorted CRITICAL (17/30) before LOW STOCK (170/190), no duplicate pills
    expect(screen.getByText("Low Stock Alerts")).toBeInTheDocument();
    expect(screen.getByText("Medicines below minimum safe reserve requiring restock or transfer")).toBeInTheDocument();
    expect(screen.getByText("Ceftriaxone 1g Injection")).toBeInTheDocument();
    expect(screen.getByText(/17 capsules left/i)).toBeInTheDocument();
    expect(screen.getByText("CRITICAL")).toHaveClass("bg-[#DC2626]", "text-[#FFFFFF]");
    expect(screen.getByText("LOW STOCK")).toHaveClass("bg-[#FEF3C7]", "text-[#B45309]");
    expect(screen.queryByText(/^Low Stock$/)).not.toBeInTheDocument();

    // Verify tab order left-to-right: Low Stock (2), Pending Transfers (1), All (3)
    const tabLow = screen.getByRole("button", { name: /^Low Stock \(2\)$/i });
    const tabTrf = screen.getByRole("button", { name: /^Pending Transfers \(1\)$/i });
    const tabAll = screen.getByRole("button", { name: /^All \(3\)$/i });
    expect(tabLow.compareDocumentPosition(tabTrf) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tabTrf.compareDocumentPosition(tabAll) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Switch to Pending Transfers (1) tab -> only Pending badge (no misleading LOW STOCK or Transfer pill)
    fireEvent.click(tabTrf);
    await waitFor(() => {
      expect(screen.getByText("Pending Stock Transfers")).toBeInTheDocument();
      expect(screen.getByText("Inter-hospital shipments awaiting approval or delivery confirmation")).toBeInTheDocument();
      expect(screen.getByText(/Amoxicillin 500mg Capsule · 62 capsules/i)).toBeInTheDocument();
      expect(screen.getAllByText(/Hooghly Medical Centre/i).length).toBeGreaterThanOrEqual(2);
      expect(screen.queryByText("LOW STOCK")).not.toBeInTheDocument();
      expect(screen.queryByText(/^Transfer$/)).not.toBeInTheDocument();
    });

    // Switch to All (3) tab -> Action Required header & subtle Transfer tag alongside Pending, zero duplicate Low Stock pill
    fireEvent.click(tabAll);
    await waitFor(() => {
      expect(screen.getByText("Action Required")).toBeInTheDocument();
      expect(screen.getByText("Low stock alerts and pending transfers needing attention")).toBeInTheDocument();
      expect(screen.getByText(/^Transfer$/)).toBeInTheDocument();
      expect(screen.queryByText(/^Low Stock$/)).not.toBeInTheDocument();
    });

    // Open Ask AI inline and ask a question
    fireEvent.click(screen.getByRole("button", { name: /^Ask AI$/i }));
    const input = screen.getByPlaceholderText(/Ask AI about shortages/i);
    fireEvent.change(input, { target: { value: "What needs immediate action?" } });
    fireEvent.click(screen.getByRole("button", { name: /^Ask$/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/Transfer 62 capsules of Amoxicillin 500mg Capsule from Hooghly Medical Centre to Barh Block PHC\./i)
      ).toBeInTheDocument();
    });
  });

  it("switches between primary navigation tabs instantaneously without loading flashes or redundant re-fetches", async () => {
    let fetchCalls: string[] = [];
    const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchCalls.push(url);
      if (url.includes("/api/auth/demo-login")) {
        return {
          ok: true,
          json: async () => ({
            access_token: "test-jwt-tabs",
            user: {
              id: "usr-admin-tabs",
              username: "admin_ananya",
              full_name: "Dr. Ananya Sharma",
              email: "ananya@medisync.demo",
              role: "network_admin",
              role_label: "Network Administrator",
              facility_id: null,
              facility_name: null,
              is_demo_account: true,
              permissions: ["overview:read", "inventory:read", "redistribution:approve"],
            },
          }),
        };
      }
      if (url.includes("/api/overview")) return { ok: true, json: async () => mockOverview };
      if (url.includes("/api/alerts")) return { ok: true, json: async () => [] };
      if (url.includes("/api/redistribution/proposals")) {
        await delay(20);
        return { ok: true, json: async () => ({ policy: { emergency_auto_approval: false }, items: [] }) };
      }
      if (url.includes("/api/redistribution/transfers")) {
        return { ok: true, json: async () => [] };
      }
      if (url.includes("/api/inventory/balances")) return { ok: true, json: async () => ({ total: 0, items: [] }) };
      if (url.includes("/api/inventory/batches")) return { ok: true, json: async () => ({ total: 0, items: [] }) };
      if (url.includes("/api/procurement/expiry-rescue")) return { ok: true, json: async () => mockExpiry };
      if (url.includes("/api/inventory/movements")) return { ok: true, json: async () => [] };
      if (url.includes("/api/inventory/data-quality")) return { ok: true, json: async () => ({ score: 95, open_count: 0, issues: [] }) };
      if (url.includes("/api/intelligence/crisis-radar")) return { ok: true, json: async () => ({ horizon_days: 7, total: 0, items: [] }) };
      if (url.includes("/api/simulations/run")) {
        return {
          ok: true,
          json: async () => ({
            summary: { newly_escalated_to_high_critical: 1, baseline_counts: { critical: 2, high: 3 }, simulated_counts: { critical: 3, high: 4 } },
            changed_items: [],
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch;

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText(/Here's what needs your attention today/i)).toBeInTheDocument();
    });

    // Wait for background prefetch to populate memory cache
    await waitFor(() => {
      expect(fetchCalls.some((u) => u.includes("/api/redistribution/proposals"))).toBe(true);
      expect(fetchCalls.some((u) => u.includes("/api/intelligence/crisis-radar"))).toBe(true);
    });
    await delay(40);

    // Click Transfers -> must render immediately without "Loading transfers..."
    fireEvent.click(screen.getAllByRole("button", { name: /^Transfers$/i })[0]);
    expect(screen.queryByText("Loading transfers...")).not.toBeInTheDocument();
    expect(screen.getByText(/Ready to Review/i)).toBeInTheDocument();

    // Click Prevent Shortages -> must render immediately without "Checking upcoming shortages..."
    fireEvent.click(screen.getAllByRole("button", { name: /^Prevent Shortages$/i })[0]);
    expect(screen.queryByText("Checking upcoming shortages...")).not.toBeInTheDocument();

    // Click Inventory -> must render immediately without "Loading MediSync AI..."
    fireEvent.click(screen.getAllByRole("button", { name: /^Inventory$/i })[0]);
    expect(screen.queryByText("Loading MediSync AI...")).not.toBeInTheDocument();

    const callsBeforeSwitchBack = fetchCalls.length;
    // Switching back across visited tabs must not re-fetch or show any loading flash
    fireEvent.click(screen.getAllByRole("button", { name: /^Overview$/i })[0]);
    expect(screen.queryByText("Loading MediSync AI...")).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: /^Transfers$/i })[0]);
    expect(screen.queryByText("Loading transfers...")).not.toBeInTheDocument();
    expect(fetchCalls.length).toBe(callsBeforeSwitchBack);
  });

  it("renders Offline Schematic Map cleanly with India silhouette, no Leaflet overlap, and non-overlapping labels across all 24 facilities", () => {
    const rawCoords: [string, string, string, string, number, number, "critical" | "high" | "surplus" | "healthy"][] = [
      ["FAC-DEL-01", "Tertiary", "New Delhi", "Delhi", 28.6139, 77.2090, "healthy"],
      ["FAC-DEL-DEP", "Regional Depot", "Ghaziabad", "Uttar Pradesh", 28.6692, 77.4538, "surplus"],
      ["FAC-LKO-01", "Tertiary", "Lucknow", "Uttar Pradesh", 26.8467, 80.9462, "high"],
      ["FAC-JAI-01", "District", "Jaipur", "Rajasthan", 26.9124, 75.7873, "high"],
      ["FAC-JAI-02", "PHC", "Chomu", "Rajasthan", 27.1680, 75.7211, "healthy"],
      ["FAC-CHD-01", "District", "Chandigarh", "Chandigarh", 30.7333, 76.7794, "healthy"],
      ["FAC-MUM-01", "Tertiary", "Mumbai", "Maharashtra", 19.0760, 72.8777, "healthy"],
      ["FAC-PUN-01", "CHC", "Baramati", "Maharashtra", 18.1517, 74.5768, "critical"],
      ["FAC-NAG-01", "District", "Nagpur", "Maharashtra", 21.1458, 79.0882, "healthy"],
      ["FAC-AMD-01", "District", "Ahmedabad", "Gujarat", 23.0225, 72.5714, "healthy"],
      ["FAC-SRT-DEP", "Regional Depot", "Surat", "Gujarat", 21.1702, 72.8311, "surplus"],
      ["FAC-BLR-01", "Tertiary", "Bengaluru", "Karnataka", 12.9716, 77.5946, "healthy"],
      ["FAC-BLR-02", "CHC", "Devanahalli", "Karnataka", 13.2466, 77.7112, "healthy"],
      ["FAC-HYD-01", "Tertiary", "Hyderabad", "Telangana", 17.3850, 78.4867, "healthy"],
      ["FAC-HYD-DEP", "Regional Depot", "Hyderabad", "Telangana", 17.4483, 78.3915, "surplus"],
      ["FAC-WGL-01", "District", "Warangal", "Telangana", 17.9689, 79.5941, "critical"],
      ["FAC-VJA-01", "CHC", "Vijayawada", "Andhra Pradesh", 16.5062, 80.6480, "healthy"],
      ["FAC-CHE-01", "Tertiary", "Chennai", "Tamil Nadu", 13.0827, 80.2707, "healthy"],
      ["FAC-MAD-01", "PHC", "Melur", "Tamil Nadu", 10.0308, 78.3389, "critical"],
      ["FAC-KOL-01", "Tertiary", "Kolkata", "West Bengal", 22.5726, 88.3639, "critical"],
      ["FAC-KOL-DEP", "Regional Depot", "Howrah", "West Bengal", 22.5958, 88.2636, "surplus"],
      ["FAC-PAT-01", "District", "Patna", "Bihar", 25.5941, 85.1376, "critical"],
      ["FAC-PAT-02", "PHC", "Barh", "Bihar", 25.4810, 85.7082, "healthy"],
      ["FAC-BHO-01", "District", "Bhopal", "Madhya Pradesh", 23.2599, 77.4126, "high"],
    ];
    const sampleNodes: NetworkNode[] = rawCoords.map(([id, facility_type, city, state, latitude, longitude, health_status]) => ({
      id,
      code: id,
      name: `${city} Facility`,
      facility_type,
      city,
      state,
      region: "India",
      latitude,
      longitude,
      bed_capacity: facility_type === "Regional Depot" ? 0 : 400,
      daily_patient_load: facility_type === "Regional Depot" ? 0 : 500,
      equity_weight: 1,
      has_cold_chain: true,
      health_status,
      critical: health_status === "critical" ? 1 : 0,
      high: health_status === "high" ? 1 : 0,
      moderate: 0,
      low: 4,
      total_usable_stock: 500,
      surplus_medicines: health_status === "surplus" ? 5 : 1,
      top_risks: [],
    }));

    const { container } = render(
      <I18nProvider>
        <NetworkMap nodes={sampleNodes} links={[]} selectedId="FAC-KOL-01" onSelectFacility={() => {}} />
      </I18nProvider>
    );

    const toggleBtn = screen.queryByRole("button", { name: /Offline Schematic View/i });
    if (toggleBtn) {
      fireEvent.click(toggleBtn);
    }

    // Leaflet DOM & controls must be completely gone (no overlap with notice banner)
    expect(container.querySelector(".leaflet-container")).toBeNull();
    expect(container.querySelector(".leaflet-control-zoom")).toBeNull();

    const svg = screen.getByLabelText("Offline Schematic India Healthcare Facility Network Map");
    expect(svg).toBeInTheDocument();
    expect(svg.querySelectorAll("path").length).toBeGreaterThan(5); // India outline + islands + state borders

    // Zoom controls exist in dedicated bar outside SVG
    expect(screen.getByRole("button", { name: "Zoom in" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Zoom out" })).toBeInTheDocument();

    // All nodes render inside India projection with disambiguated labels
    expect(svg.querySelectorAll("g[data-facility-node]").length).toBe(sampleNodes.length);
    expect(screen.getByText("Hyderabad Depot", { selector: "text" })).toBeInTheDocument();
    expect(screen.getByText("Ghaziabad", { selector: "text" })).toBeInTheDocument();
    expect(screen.getByText("New Delhi", { selector: "text" })).toBeInTheDocument();

    // Verify no SVG label bounding boxes collide
    const svgLabels = Array.from(svg.querySelectorAll("text"));
    expect(svgLabels.length).toBe(sampleNodes.length);
    const labelBoxes = svgLabels.map((el) => {
      const lx = Number(el.getAttribute("x"));
      const ly = Number(el.getAttribute("y"));
      const anchor = el.getAttribute("text-anchor") || "start";
      const w = (el.textContent || "").length * 5.2;
      const left = anchor === "start" ? lx : anchor === "end" ? lx - w : lx - w / 2;
      return { name: el.textContent, left, right: left + w, top: ly - 9, bottom: ly + 2 };
    });
    for (let i = 0; i < labelBoxes.length; i++) {
      for (let j = i + 1; j < labelBoxes.length; j++) {
        const a = labelBoxes[i];
        const b = labelBoxes[j];
        const ox = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
        const oy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        expect(ox * oy, `Labels ${a.name} and ${b.name} overlap`).toBe(0);
      }
    }

    // Zooming in works cleanly
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(screen.getByText("1.5x")).toBeInTheDocument();
  });

  it("renders Markdown bold and nested bullets cleanly in MediFlow Copilot without raw ** symbols", async () => {
    const mdResponse = [
      "Right now, we are tracking **9 critical and 3 high stockout risks**, **1 pending transfer proposals**, and **7 near-expiry batches**.",
      "",
      "* **Salbutamol 100mcg Inhaler (Batch: IN-P-01-0376)**",
      "  * **Location:** Konkan Apex Medical Centre - Mumbai",
      "  * **At Risk:** 34 inhalers",
      "- Check e.g., *\"Which facilities have critical stockouts?\"*",
    ].join("\n");

    const { container } = render(<MarkdownText text={mdResponse} />);
    expect(container.textContent).not.toContain("**");
    expect(container.textContent).not.toContain("* ");
    expect(container.querySelectorAll("strong").length).toBe(6);
    expect(container.querySelectorAll("ul").length).toBeGreaterThanOrEqual(2);
    expect(container.querySelectorAll("em").length).toBe(1);

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        question: "Which batches are likely to expire before use?",
        intent: "expiry_rescue",
        horizon_days: 7,
        answer: mdResponse,
        mode: "gemini_grounded",
        citations: [{ batch_id: "BAT-1" }],
        suggested_prompts: [],
        disclaimer: "Synthetic data.",
      }),
    }) as unknown as typeof fetch;

    const { container: chatContainer } = render(
      <I18nProvider>
        <MediFlowCopilot horizonDays={7} />
      </I18nProvider>
    );
    const input = screen.getByPlaceholderText(/Ask MediFlow Copilot/i);
    fireEvent.change(input, { target: { value: "Which batches are likely to expire before use?" } });
    fireEvent.click(screen.getByRole("button", { name: /^Ask$/i }));

    await waitFor(() => {
      expect(screen.getByText("Salbutamol 100mcg Inhaler (Batch: IN-P-01-0376)")).toBeInTheDocument();
    });
    expect(chatContainer.textContent).not.toContain("**");
  });

  it("applies sleek translucent dark-mode classes to Urgent, Low, Pending, Rejected, and Open badges", () => {
    const { container } = render(
      <I18nProvider>
        <div>
          <SeverityBadge severity="critical" />
          <SeverityBadge severity="high" />
          <SeverityBadge severity="moderate" />
          <SeverityBadge severity="low" />
          <SeverityBadge severity="expired" />
          <StatusPill status="pending" />
          <StatusPill status="rejected" />
          <StatusPill status="open" />
          <StatusPill status="completed" />
        </div>
      </I18nProvider>
    );

    const urgentBadge = screen.getByText("Urgent").closest("span")!;
    expect(urgentBadge.className).toContain("dark:bg-red-950/60");
    expect(urgentBadge.className).toContain("dark:border-red-500/30");
    expect(urgentBadge.className).toContain("dark:text-red-400");

    const lowBadge = screen.getByText("Low").closest("span")!;
    expect(lowBadge.className).toContain("dark:bg-amber-950/60");
    expect(lowBadge.className).toContain("dark:border-amber-500/30");
    expect(lowBadge.className).toContain("dark:text-amber-400");

    const pendingPill = screen.getByText("pending");
    expect(pendingPill.className).toContain("dark:bg-amber-950/60");
    expect(pendingPill.className).toContain("dark:border-amber-500/30");
    expect(pendingPill.className).toContain("dark:text-amber-400");

    const rejectedPill = screen.getByText("rejected");
    expect(rejectedPill.className).toContain("dark:bg-red-950/60");
    expect(rejectedPill.className).toContain("dark:border-red-500/30");
    expect(rejectedPill.className).toContain("dark:text-red-400");

    const openPill = screen.getByText("open");
    expect(openPill.className).toContain("dark:bg-amber-950/60");
    expect(openPill.className).toContain("dark:border-amber-500/30");
    expect(openPill.className).toContain("dark:text-amber-400");

    // Ensure no invalid Tailwind v3 opacity suffixes remain
    expect(container.innerHTML).not.toMatch(/\/18\b|\/12\b/);
  });

  it("renders persistent ambient botanical background and frosted-glass cards without altering controls", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/demo-login")) {
        return {
          ok: true,
          json: async () => ({
            access_token: "test-jwt-ambient",
            user: {
              id: "usr-admin-ambient",
              username: "admin_ananya",
              full_name: "Dr. Ananya Sharma",
              email: "ananya@medisync.demo",
              role: "network_admin",
              role_label: "Network Administrator",
              facility_id: null,
              facility_name: null,
              is_demo_account: true,
              permissions: ["overview:read", "inventory:read"],
            },
          }),
        };
      }
      if (url.includes("/api/overview")) return { ok: true, json: async () => mockOverview };
      if (url.includes("/api/alerts")) return { ok: true, json: async () => [] };
      if (url.includes("/api/simulations/run")) {
        return {
          ok: true,
          json: async () => ({
            summary: { newly_escalated_to_high_critical: 1, baseline_counts: { critical: 2, high: 3 }, simulated_counts: { critical: 3, high: 4 } },
            changed_items: [],
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch;

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("ambient-botanical-bg")).toBeInTheDocument();
      expect(screen.getByTestId("ai-command-brief")).toBeInTheDocument();
    });

    const bg = screen.getByTestId("ambient-botanical-bg");
    expect(bg.className).toContain("fixed");
    expect(bg.className).toContain("inset-0");
    expect(bg.className).toContain("z-0");
    expect(bg.className).toContain("pointer-events-none");
    expect(bg.className).toContain("overflow-hidden");
    expect(bg.querySelectorAll("svg").length).toBe(3); // Top-right wave, bottom-left wave, bottom-right botanical branch

    const main = bg.parentElement!.querySelector("main")!;
    expect(main.className).toContain("relative");
    expect(main.className).toContain("z-10");

    const aiBrief = screen.getByTestId("ai-command-brief");
    expect(aiBrief.className).toContain("bg-white/85");
    expect(aiBrief.className).toContain("backdrop-blur-md");
    expect(aiBrief.className).toContain("dark:bg-zinc-900/85");

    // Switching tabs keeps the exact same ambient background element mounted
    fireEvent.click(screen.getAllByRole("button", { name: /^Inventory$/i })[0]);
    expect(screen.getByTestId("ambient-botanical-bg")).toBe(bg);
    expect(bg.innerHTML).not.toContain("sil-");
  });

  it("fixes Inventory drawer portal & batch loading, removes duplicate city names, and renders action comparison and donor safety checks", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/demo-login")) {
        return {
          ok: true,
          json: async () => ({
            access_token: "test-jwt-enhancements",
            user: {
              id: "usr-admin-enh",
              username: "admin_ananya",
              full_name: "Dr. Ananya Sharma",
              email: "ananya@medisync.demo",
              role: "network_admin",
              role_label: "Network Administrator",
              facility_id: null,
              facility_name: null,
              is_demo_account: true,
              permissions: [
                "overview:read",
                "inventory:read",
                "inventory:write",
                "intelligence:read",
                "redistribution:read",
                "redistribution:create",
                "simulations:run",
              ],
            },
          }),
        };
      }
      if (url.includes("/api/overview")) {
        return {
          ok: true,
          json: async () => mockOverview,
        };
      }
      if (url.includes("/api/alerts")) return { ok: true, json: async () => [] };
      if (url.includes("/api/inventory/balances")) {
        return {
          ok: true,
          json: async () => ({
            total: 1,
            items: [
              {
                facility_id: "FAC-VJA-01",
                facility_name: "Krishna Valley CHC (Synthetic) - Vijayawada",
                city: "Vijayawada",
                medicine_id: "MED-ORS-WHO",
                generic_name: "ORS WHO Formula Sachet",
                unit: "sachets",
                usable_stock: 57,
                shelf_stock: 100,
                usable_before_expiry_stock: 60,
                expiring_excess_stock: 40,
                days_remaining: 2.2,
                stock_status: "Critical",
                expiry_concern: "Expires in 18 days",
              },
            ],
          }),
        };
      }
      if (url.includes("/api/inventory/batches") && url.includes("facility_id=FAC-VJA-01")) {
        return {
          ok: true,
          json: async () => ({
            total: 1,
            items: [
              {
                id: "BAT-VJA-ORS-1",
                batch_number: "IN-GI01-9910",
                facility_id: "FAC-VJA-01",
                medicine_id: "MED-ORS-WHO",
                quantity_available: 57,
                unit: "sachets",
                expiry_date: "2026-12-26",
                days_to_expiry: 18,
              },
            ],
          }),
        };
      }
      if (url.includes("/api/inventory/batches")) return { ok: true, json: async () => ({ total: 0, items: [] }) };
      if (url.includes("/api/procurement/expiry-rescue")) return { ok: true, json: async () => mockExpiry };
      if (url.includes("/api/inventory/movements")) return { ok: true, json: async () => [] };
      if (url.includes("/api/inventory/data-quality")) return { ok: true, json: async () => ({ score: 96, open_count: 0, issues: [] }) };
      if (url.includes("/api/redistribution/proposals")) {
        return {
          ok: true,
          json: async () => ({
            policy: { emergency_auto_approval: false },
            items: [
              {
                id: "PROP-SAFE-1",
                medicine_id: "MED-AMOX-500",
                medicine_name: "Amoxicillin 500mg Capsule",
                unit: "capsules",
                donor_facility_id: "FAC-HYD-DEP",
                donor_facility_name: "Deccan Central Supply Depot - Hyderabad",
                recipient_facility_id: "FAC-PAT-02",
                recipient_facility_name: "Barh Block PHC - Patna Rural",
                recipient_severity: "critical",
                batch_id: "BAT-1",
                batch_number: "IN-ABX1-0001",
                expiry_date: "2026-12-25",
                days_to_expiry: 17,
                proposed_quantity: 80,
                donor_available_before: 420,
                donor_safety_stock: 40,
                recipient_available_before: 17,
                recipient_shortage_qty: 80,
                distance_km: 850,
                estimated_transport_hours: 19.2,
                estimated_transport_cost_inr: 9800,
                priority_score: 9.5,
                equity_score: 1.4,
                explanation: "Safe FEFO transfer.",
                constraints: [],
                safety_assessment: {
                  passed: true,
                  shortage_shifted: false,
                  summary: "SAFE",
                  sender: { before_stock: 420, after_stock: 340, before_days: 80, after_days: 65, before_risk: "low", after_risk: "low" },
                  receiver: { before_stock: 17, after_stock: 97, before_days: 1.6, after_days: 9.2, before_risk: "critical", after_risk: "low" },
                  logistics: { vehicle_type: "Standard Logistics Van", vehicle_capacity_units: 1000, vehicle_utilization_pct: 8.0, cold_chain_verified: true, travel_time_ok: true, vehicle_capacity_ok: true, expiry_ok: true },
                },
                auto_approval_eligible: false,
                auto_approval_reason: "OFF",
                status: "pending",
                created_by: "admin_ananya",
                created_at: "2026-12-08T10:00:00Z",
                is_demo_scenario: false,
              },
            ],
          }),
        };
      }
      if (url.includes("/api/redistribution/transfers")) return { ok: true, json: async () => [] };
      if (url.includes("/api/intelligence/crisis-radar")) {
        return {
          ok: true,
          json: async () => ({
            horizon_days: 7,
            total: 1,
            items: [
              {
                facility_id: "FAC-PAT-02",
                facility_name: "Barh Block PHC (Synthetic) - Patna Rural",
                facility_type: "PHC",
                city: "Barh",
                state: "Bihar",
                region: "East",
                equity_weight: 1.4,
                has_cold_chain: false,
                medicine_id: "MED-AMOX-500",
                medicine_code: "ESS-ABX-01",
                medicine_name: "Amoxicillin 500mg Capsule",
                category: "Antibiotics",
                unit: "capsules",
                essentiality: "critical_essential",
                requires_cold_chain: false,
                unit_cost_inr: 4.2,
                current_stock: 17,
                earliest_expiry: "2026-12-25",
                avg_daily_demand: 10.5,
                naive_avg_daily_demand: 6.0,
                hidden_demand_uplift: 4.5,
                censored_days_detected: 3,
                censored_demand_corrected: true,
                predicted_consumption: 74,
                expected_replenishment: 0,
                open_po_total: 0,
                supplier_lead_time_days: 4,
                safety_stock: 30,
                lead_time_demand: 42,
                reorder_point: 72,
                projected_remaining_stock: -57,
                days_remaining: 1.6,
                predicted_shortage_date: "2026-12-09",
                supply_status: "Critical",
                recommended_action: "Arrange transfer",
                plain_explanation: "17 capsules cover ~2 days.",
                severity: "critical",
                contributing_factors: ["Hidden demand adjusted."],
                forecast_model: "Exponential Smoothing (SES)",
                forecast_metrics: { mae: 1.2, rmse: 1.6, wape: 0.1 },
                baselines: [],
                daily_forecast: [10.5, 10.5, 10.5],
                forecast_dates: ["2026-12-08", "2026-12-09", "2026-12-10"],
                confidence_score: 76,
                confidence_level: "High",
                confidence_reasons: ["Hidden demand corrected."],
                spike_detected: false,
                decision_card: {
                  what_is_happening: "Low stock.",
                  affected_entity: "Barh Block PHC",
                  why_it_matters: "Critical antibiotic.",
                  supporting_evidence: "17 capsules.",
                  recommended_action: "Arrange transfer.",
                  expected_benefit: "Prevents stockout.",
                  risks_and_constraints: "Advisory.",
                  confidence_summary: "High.",
                  if_no_action: "Runs out in 1.6 days.",
                },
              },
            ],
          }),
        };
      }
      if (url.includes("/api/intelligence/action-options")) {
        return {
          ok: true,
          json: async () => ({
            facility_id: "FAC-PAT-02",
            facility_name: "Barh Block PHC",
            medicine_id: "MED-AMOX-500",
            medicine_name: "Amoxicillin 500mg Capsule",
            unit: "capsules",
            current_stock: 17,
            needed_quantity: 87,
            horizon_days: 7,
            options: [
              { action_type: "transfer", label: "Inter-Facility Transfer", feasible: true, recommended: true, source_detail: "From Deccan Central Depot (270 km)", arrival_time_hours: 7.1, arrival_time_label: "~7.1 hrs", estimated_cost_inr: 3135, units_covered: 87, remaining_risk: "Low", remaining_risk_detail: "Receiver moves to 9.9d cover.", requires_pharmacist_approval: false },
              { action_type: "urgent_purchase", label: "Urgent Purchase", feasible: true, recommended: false, source_detail: "Primary supplier", arrival_time_hours: 72, arrival_time_label: "3 days (expedited)", estimated_cost_inr: 630, units_covered: 100, remaining_risk: "High", remaining_risk_detail: "Exposure before arrival.", requires_pharmacist_approval: false },
              { action_type: "substitute", label: "Pharmacist-Approved Substitute", feasible: true, recommended: false, source_detail: "On-shelf Azithromycin 500mg Tablet", arrival_time_hours: 0.5, arrival_time_label: "Immediate (on-site shelf)", estimated_cost_inr: 575, units_covered: 50, remaining_risk: "Watch", remaining_risk_detail: "Pharmacist approval required.", requires_pharmacist_approval: true },
              { action_type: "wait", label: "Wait / Monitor Pipeline", feasible: true, recommended: false, source_detail: "Take no action", arrival_time_hours: null, arrival_time_label: "No inbound shipment", estimated_cost_inr: 0, units_covered: 0, remaining_risk: "Critical", remaining_risk_detail: "Stockout risk in ~1.6 days.", requires_pharmacist_approval: false },
            ],
          }),
        };
      }
      if (url.includes("/api/simulations/run")) {
        return {
          ok: true,
          json: async () => ({
            summary: { newly_escalated_to_high_critical: 1, baseline_counts: { critical: 2, high: 3 }, simulated_counts: { critical: 3, high: 4 } },
            changed_items: [],
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch;

    render(<App />);

    // Overview displays readable first name ("Ananya", not "Dr.")
    await waitFor(() => {
      expect(screen.getAllByText(/Ananya/).length).toBeGreaterThanOrEqual(2);
    });

    // Inventory tab: clean facility label, portaled drawer + fetched batches + shelf vs usable stock
    fireEvent.click(screen.getAllByRole("button", { name: /^Inventory$/i })[0]);
    await waitFor(() => {
      expect(screen.getByText("ORS WHO Formula Sachet")).toBeInTheDocument();
      expect(screen.getByText("Krishna Valley CHC - Vijayawada")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText("ORS WHO Formula Sachet"));
    await waitFor(() => {
      const dialog = screen.getByRole("dialog");
      expect(dialog).toBeInTheDocument();
      expect(screen.getByText("IN-GI01-9910")).toBeInTheDocument();
      expect(screen.getByText("100 sachets")).toBeInTheDocument();
      expect(screen.getByText("60 sachets")).toBeInTheDocument();
      expect(screen.getByText("40 sachets")).toBeInTheDocument();
    });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Transfers tab: renders Before -> After Sender & Receiver safety checks
    fireEvent.click(screen.getAllByRole("button", { name: /^Transfers$/i })[0]);
    await waitFor(() => {
      expect(screen.getByText(/Sender Check \(Before → After\)/i)).toBeInTheDocument();
      expect(screen.getByText(/Receiver Check \(Before → After\)/i)).toBeInTheDocument();
      expect(screen.getByText(/Standard Logistics Van/i)).toBeInTheDocument();
    });

    // Prevent Shortages tab: opens Action Comparison inside Forecast Drawer
    fireEvent.click(screen.getAllByRole("button", { name: /^Prevent Shortages$/i })[0]);
    await waitFor(() => {
      expect(screen.getAllByText("Amoxicillin 500mg Capsule").length).toBeGreaterThanOrEqual(1);
    });
    const amoxMatches = screen.getAllByText("Amoxicillin 500mg Capsule");
    fireEvent.click(amoxMatches[amoxMatches.length - 1]);
    await waitFor(() => {
      expect(screen.getByText(/Compare Action Options/i)).toBeInTheDocument();
      expect(screen.getByText("Inter-Facility Transfer")).toBeInTheDocument();
      expect(screen.getByText("Urgent Purchase")).toBeInTheDocument();
      expect(screen.getByText("Pharmacist-Approved Substitute")).toBeInTheDocument();
      expect(screen.getByText("Wait / Monitor Pipeline")).toBeInTheDocument();
    });
    fireEvent.keyDown(window, { key: "Escape" });

    // Crisis Simulator tab shows labeled inputs with inline units and synced 1-click presets
    fireEvent.click(screen.getByRole("button", { name: /What-If Test/i }));
    expect(screen.getByLabelText("Scenario Type")).toBeInTheDocument();
    expect(screen.getByLabelText("Target Region")).toBeInTheDocument();
    const multInput = screen.getByLabelText("Demand Multiplier") as HTMLInputElement;
    expect(multInput.value).toBe("2.6");
    const delayInput = screen.getByLabelText("Duration") as HTMLInputElement;
    expect(delayInput.value).toBe("2");

    expect(screen.getByRole("button", { name: /Dengue Spike \(2\.6x\)/i })).toBeInTheDocument();
    const supBtn = screen.getByRole("button", { name: /Supplier Delay \(\+6d\)/i });
    const roadBtn = screen.getByRole("button", { name: /Road Closure \(\+4d\)/i });
    expect(supBtn).toBeInTheDocument();
    expect(roadBtn).toBeInTheDocument();

    // Clicking Supplier Delay (+6d) syncs multiplier=1.0, delay=6, and relabels field to Lead-Time Delay
    fireEvent.click(supBtn);
    await waitFor(() => {
      expect((screen.getByLabelText("Demand Multiplier") as HTMLInputElement).value).toBe("1.0");
      expect((screen.getByLabelText("Lead-Time Delay") as HTMLInputElement).value).toBe("6");
    });

    // Clicking Road Closure (+4d) syncs multiplier=1.0, delay=4
    fireEvent.click(roadBtn);
    await waitFor(() => {
      expect((screen.getByLabelText("Demand Multiplier") as HTMLInputElement).value).toBe("1.0");
      expect((screen.getByLabelText("Lead-Time Delay") as HTMLInputElement).value).toBe("4");
    });

    // Editing multiplier manually clears active preset into Custom Scenario mode
    fireEvent.change(screen.getByLabelText("Demand Multiplier"), { target: { value: "3.2" } });
    expect(screen.getByText("Custom Scenario")).toBeInTheDocument();
  });

  it("enforces deterministic inventoryRules math and two-stage IN_TRANSIT -> Confirm Delivery workflow with high-contrast Urgent Alerts", async () => {
    expect(calculateMinReserve(12.2, 3)).toBe(37);
    expect(getStockStatus(15, 30)).toBe("CRITICAL");
    expect(getStockStatus(25, 30)).toBe("LOW");
    expect(getStockStatus(45, 30)).toBe("MODERATE");
    expect(getStockStatus(90, 30)).toBe("HIGH");

    // Monotonicity check: dropping sender stock from 111 to 31 (with minReserve=40) strictly lowers tier HIGH -> LOW
    const evalDrop = evaluateTransferSafety(111, 80, 40);
    expect(evalDrop.isSafe).toBe(false);
    expect(evalDrop.beforeStatus).toBe("HIGH");
    expect(evalDrop.afterStatus).toBe("LOW");

    // High-contrast Urgent Alert card styling & clean facility message
    const onAlertAction = vi.fn();
    const { unmount } = render(
      <I18nProvider>
        <AlertCard
          alert={{
            id: "ALT-1",
            category: "stockout_risk",
            severity: "critical",
            facility_id: "FAC-JAI-02",
            medicine_id: "MED-ORS-WHO",
            title: "Critical Stockout Risk: ORS WHO Formula Sachet",
            message: "Chomu Rural PHC (Synthetic) - Jaipur Rural has ~1.4 days left (12 sachets) vs 3d lead time.",
            status: "active",
            created_at: "2026-12-08T10:00:00Z",
          }}
          onAction={onAlertAction}
        />
      </I18nProvider>
    );
    expect(screen.getByText("URGENT")).toBeInTheDocument();
    expect(screen.getByText("~1.4 days left")).toHaveClass("font-bold", "text-[#991B1B]");
    expect(screen.queryByText(/Synthetic/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Acknowledge/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Resolve/i })).toBeInTheDocument();
    unmount();

    // Two-stage Transfer workflow in TransfersPage
    let proposalStatus: "pending" | "in_transit" | "completed" = "pending";
    let recStock = 12;
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/demo-login")) {
        return {
          ok: true,
          json: async () => ({
            access_token: "test-jwt-stages",
            user: {
              id: "usr-admin-stages",
              username: "admin_ananya",
              full_name: "Dr. Ananya Sharma",
              email: "ananya@medisync.demo",
              role: "network_admin",
              role_label: "Network Administrator",
              facility_id: null,
              facility_name: null,
              is_demo_account: true,
              permissions: ["overview:read", "inventory:read", "redistribution:read", "redistribution:approve", "redistribution:execute"],
            },
          }),
        };
      }
      if (url.includes("/api/overview")) return { ok: true, json: async () => mockOverview };
      if (url.includes("/api/alerts")) return { ok: true, json: async () => [] };
      if (url.includes("/api/redistribution/proposals/PROP-2STAGE/approve")) {
        proposalStatus = "in_transit";
        return { ok: true, json: async () => ({ status: "in_transit" }) };
      }
      if (url.includes("/api/redistribution/proposals/PROP-2STAGE/complete")) {
        proposalStatus = "completed";
        recStock = 79;
        return { ok: true, json: async () => ({ status: "completed" }) };
      }
      if (url.includes("/api/redistribution/proposals")) {
        return {
          ok: true,
          json: async () => ({
            policy: { emergency_auto_approval: false },
            items: [
              {
                id: "PROP-2STAGE",
                medicine_id: "MED-ORS-WHO",
                medicine_name: "ORS WHO Formula Sachet",
                unit: "sachets",
                donor_facility_id: "FAC-DEL-DEP",
                donor_facility_name: "North Central Supply Depot - Ghaziabad",
                recipient_facility_id: "FAC-JAI-02",
                recipient_facility_name: "Chomu Rural PHC - Jaipur Rural",
                recipient_severity: "critical",
                batch_id: "BAT-1",
                batch_number: "IN-GI01-0001",
                expiry_date: "2026-12-22",
                days_to_expiry: 14,
                proposed_quantity: 67,
                donor_available_before: 162,
                donor_safety_stock: 45,
                recipient_available_before: recStock,
                recipient_safety_stock: 30,
                recipient_shortage_qty: 67,
                in_transit_qty: proposalStatus === "in_transit" ? 67 : 0,
                distance_km: 238.4,
                estimated_transport_hours: 6.5,
                estimated_transport_cost_inr: 2800,
                priority_score: 9.2,
                equity_score: 1.5,
                explanation: "Safe FEFO transfer.",
                constraints: [],
                safety_assessment: {
                  passed: true,
                  shortage_shifted: false,
                  summary: "SAFE",
                  sender: { before_stock: 162, after_stock: 95, before_days: 15, after_days: 9, before_risk: "low", after_risk: "low", safety_stock: 45, min_reserve: 45 },
                  receiver: { before_stock: recStock, after_stock: recStock + 67, before_days: 1.4, after_days: 9.2, before_risk: "critical", after_risk: "low", safety_stock: 30, min_reserve: 30 },
                  logistics: { vehicle_type: "Standard Logistics Van", vehicle_capacity_units: 1000, vehicle_utilization_pct: 6.7, cold_chain_verified: true, travel_time_ok: true, vehicle_capacity_ok: true, expiry_ok: true },
                },
                auto_approval_eligible: false,
                auto_approval_reason: "OFF",
                status: proposalStatus,
                created_by: "admin_ananya",
                created_at: "2026-12-08T10:00:00Z",
                is_demo_scenario: false,
              },
            ],
          }),
        };
      }
      if (url.includes("/api/redistribution/transfers")) {
        return { ok: true, json: async () => (proposalStatus === "completed" ? [{ id: "TRF-1", medicine_name: "ORS WHO Formula Sachet", unit: "sachets", donor_facility_name: "North Central Supply Depot - Ghaziabad", recipient_facility_name: "Chomu Rural PHC - Jaipur Rural", quantity_transferred: 67, estimated_value_saved_inr: 301.5, executed_at: "2026-12-08T12:00:00Z" }] : []) };
      }
      if (url.includes("/api/simulations/run")) {
        return {
          ok: true,
          json: async () => ({
            summary: { newly_escalated_to_high_critical: 1, baseline_counts: { critical: 2, high: 3 }, simulated_counts: { critical: 3, high: 4 } },
            changed_items: [],
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch;

    render(<App />);
    await waitFor(() => {
      expect(screen.getAllByRole("button", { name: /^Transfers$/i }).length).toBeGreaterThanOrEqual(1);
    });
    fireEvent.click(screen.getAllByRole("button", { name: /^Transfers$/i })[0]);

    await waitFor(() => {
      expect(screen.getByText(/✓ Sender keeps min\. reserve \(45 sachets\)/i)).toBeInTheDocument();
      expect(screen.getByText(/162 sachets → 95 sachets \(HIGH → HIGH\)/i)).toBeInTheDocument();
      expect(screen.getByText(/12 sachets → 79 sachets \(CRITICAL → HIGH\)/i)).toBeInTheDocument();
    });

    // Stage 1: Click Approve -> transitions to In Transit + +67 sachets incoming + Confirm Delivery button
    fireEvent.click(screen.getByRole("button", { name: /^Approve$/i }));
    await waitFor(() => {
      expect(screen.getByText("In Transit")).toBeInTheDocument();
      expect(screen.getByText(/\+67 sachets incoming/i)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Confirm Delivery/i })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Reject/i })).not.toBeInTheDocument();
    });

    // Stage 2: Click Confirm Delivery -> proposal completes and moves to Completed tab
    fireEvent.click(screen.getByRole("button", { name: /Confirm Delivery/i }));
    await waitFor(() => {
      expect(screen.getByText(/Completed \(1\)/i)).toBeInTheDocument();
    });
  });

  it("renders compact floating Guided Demo dock with auto-routing, live spotlighting across Steps 1-6, and clean Reset", async () => {
    let demoStep = 0;
    const demoStepsMeta = [
      { step: 0, title: "Ready", description: "Baseline healthcare network loaded." },
      { step: 1, title: "Healthy Stock Baseline", description: "All hospitals operating safely above minimum reserve." },
      { step: 2, title: "Sudden Demand Surge", description: "Patient admissions spike at Krishna Valley CHC, accelerating Ceftriaxone usage." },
      { step: 3, title: "AI Stockout Warning", description: "System detects stock will breach minimum reserve before standard restock arrives." },
      { step: 4, title: "Smart Transfer Match", description: "AI locates surplus stock at Deccan Central Depot (Hyderabad) using earliest-expiry (FEFO) matching." },
      { step: 5, title: "Pharmacist Approval", description: "Reviewing reserve safety checks and dispatching the transfer (In Transit)." },
      { step: 6, title: "Delivery Confirmed", description: "Stock received, inventory audit logged, and critical alert automatically resolved." },
    ];

    const buildDemoPayload = (step: number) => {
      const stock = step === 1 ? 256 : step <= 5 ? 42 : 162;
      const severity = step === 1 || step === 6 ? "low" : "critical";
      const propStatus = step === 4 ? "pending" : step === 5 ? "in_transit" : "completed";
      return {
        is_active: step > 0,
        current_step: step,
        steps: demoStepsMeta,
        target_facility_id: "FAC-VJA-01",
        target_medicine_id: "MED-CEFT-1G",
        donor_facility_id: "FAC-HYD-DEP",
        target_status: {
          facility_id: "FAC-VJA-01",
          facility_name: "Krishna Valley CHC - Vijayawada",
          medicine_id: "MED-CEFT-1G",
          medicine_name: "Ceftriaxone 1g Injection",
          unit: "vials",
          current_stock: stock,
          safety_stock: 32,
          severity,
          days_remaining: step === 1 ? 16 : step <= 5 ? 1.3 : 10.1,
        },
        donor_status: null,
        proposal:
          step >= 4
            ? {
                id: "PROP-DEMO-1",
                medicine_id: "MED-CEFT-1G",
                medicine_name: "Ceftriaxone 1g Injection",
                unit: "vials",
                donor_facility_id: "FAC-HYD-DEP",
                donor_facility_name: "Deccan Central Supply Depot - Hyderabad",
                recipient_facility_id: "FAC-VJA-01",
                recipient_facility_name: "Krishna Valley CHC - Vijayawada",
                recipient_severity: "critical",
                batch_id: "BAT-DEMO-1",
                batch_number: "IN-ABX3-0001",
                expiry_date: "2026-12-26",
                days_to_expiry: 18,
                proposed_quantity: 120,
                donor_available_before: 900,
                donor_safety_stock: 80,
                recipient_available_before: 42,
                recipient_safety_stock: 32,
                recipient_shortage_qty: 120,
                in_transit_qty: step === 5 ? 120 : 0,
                distance_km: 270,
                estimated_transport_hours: 7.1,
                estimated_transport_cost_inr: 3497,
                priority_score: 9.8,
                equity_score: 1.42,
                explanation: "FEFO match.",
                constraints: [],
                safety_assessment: {
                  passed: true,
                  shortage_shifted: false,
                  summary: "SAFE",
                  sender: { before_stock: 900, after_stock: 780, before_days: 65, after_days: 56, before_risk: "low", after_risk: "low", safety_stock: 80, min_reserve: 80 },
                  receiver: { before_stock: 42, after_stock: 162, before_days: 1.3, after_days: 10.1, before_risk: "critical", after_risk: "low", safety_stock: 32, min_reserve: 32 },
                  logistics: { vehicle_type: "Standard Logistics Van", vehicle_capacity_units: 1000, vehicle_utilization_pct: 12, cold_chain_verified: true, travel_time_ok: true, vehicle_capacity_ok: true, expiry_ok: true },
                },
                auto_approval_eligible: false,
                auto_approval_reason: "OFF",
                status: propStatus,
                created_by: "admin_ananya",
                created_at: "2026-12-08T10:00:00Z",
                is_demo_scenario: true,
              }
            : null,
        emergency_auto_approval: false,
        impact: {
          completed_impact: {
            simulated_transfers_completed: step === 6 ? 1 : 0,
            simulated_stockout_incidents_mitigated: step === 6 ? 1 : 0,
            units_redistributed: step === 6 ? 120 : 0,
            expiry_wastage_avoided_units: 0,
            expiry_value_saved_inr: 0,
            emergency_procurement_premium_avoided_inr: step === 6 ? 3168 : 0,
            medicine_value_redistributed_inr: step === 6 ? 5760 : 0,
            estimated_transport_cost_inr: step === 6 ? 3497 : 0,
            net_simulated_savings_inr: step === 6 ? 3168 : 0,
            redistribution_value_to_cost_ratio: 1.6,
          },
          potential_impact: { active_proposals_count: 1, potential_units_to_redistribute: 120, potential_medicine_value_inr: 5760, potential_expiry_rescue_units: 0, potential_expiry_value_saved_inr: 0 },
          formulas: {},
        },
        synthetic_disclaimer: "",
      };
    };

    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/demo-login")) {
        return {
          ok: true,
          json: async () => ({
            access_token: "test-jwt-tour",
            user: {
              id: "usr-admin-tour",
              username: "admin_ananya",
              full_name: "Dr. Ananya Sharma",
              email: "ananya@medisync.demo",
              role: "network_admin",
              role_label: "Network Administrator",
              facility_id: null,
              facility_name: null,
              is_demo_account: true,
              permissions: ["overview:read", "inventory:read", "intelligence:read", "redistribution:read", "redistribution:approve", "redistribution:execute", "demo:control"],
            },
          }),
        };
      }
      if (url.includes("/api/overview")) return { ok: true, json: async () => mockOverview };
      if (url.includes("/api/alerts")) return { ok: true, json: async () => [] };
      if (url.includes("/api/demo/start")) {
        demoStep = 1;
        return { ok: true, json: async () => buildDemoPayload(demoStep) };
      }
      if (url.includes("/api/demo/reset")) {
        demoStep = 0;
        return { ok: true, json: async () => buildDemoPayload(demoStep) };
      }
      if (url.includes("/api/demo/step")) {
        const match = url.match(/target_step=(\d+)/);
        demoStep = match ? Number(match[1]) : Math.min(6, demoStep + 1);
        return { ok: true, json: async () => buildDemoPayload(demoStep) };
      }
      if (url.includes("/api/inventory/balances")) {
        const stock = demoStep <= 1 ? 256 : demoStep <= 5 ? 42 : 162;
        return {
          ok: true,
          json: async () => ({
            total: 1,
            items: [
              {
                facility_id: "FAC-VJA-01",
                facility_name: "Krishna Valley CHC - Vijayawada",
                city: "Vijayawada",
                medicine_id: "MED-CEFT-1G",
                generic_name: "Ceftriaxone 1g Injection",
                unit: "vials",
                usable_stock: stock,
                days_remaining: demoStep <= 1 ? 16 : 1.3,
                stock_status: demoStep <= 1 || demoStep === 6 ? "Healthy" : "Critical",
                expiry_concern: "No near expiry",
              },
            ],
          }),
        };
      }
      if (url.includes("/api/inventory/movements")) {
        return {
          ok: true,
          json: async () =>
            demoStep >= 6
              ? [
                  {
                    id: "MOV-DEMO-IN",
                    facility_id: "FAC-VJA-01",
                    facility_name: "Krishna Valley CHC - Vijayawada",
                    medicine_id: "MED-CEFT-1G",
                    medicine_name: "Ceftriaxone 1g Injection",
                    unit: "vials",
                    batch_number: "TR-IN-ABX3-001",
                    movement_type: "transfer_in",
                    quantity_delta: 120,
                    previous_qty: 42,
                    new_qty: 162,
                    reason: "Stock Transfer from Deccan Central Supply Depot - Hyderabad",
                    created_at: "2026-12-08T12:15:00Z",
                  },
                ]
              : [],
        };
      }
      if (url.includes("/api/procurement/expiry-rescue")) return { ok: true, json: async () => mockExpiry };
      if (url.includes("/api/inventory/data-quality")) return { ok: true, json: async () => ({ score: 96, open_count: 0, issues: [] }) };
      if (url.includes("/api/intelligence/crisis-radar")) {
        return {
          ok: true,
          json: async () => ({
            horizon_days: 7,
            total: 1,
            items: [
              {
                facility_id: "FAC-VJA-01",
                facility_name: "Krishna Valley CHC - Vijayawada",
                facility_type: "CHC",
                city: "Vijayawada",
                state: "Andhra Pradesh",
                region: "South",
                equity_weight: 1.42,
                has_cold_chain: true,
                medicine_id: "MED-CEFT-1G",
                medicine_code: "ESS-ABX-03",
                medicine_name: "Ceftriaxone 1g Injection",
                category: "Antibiotics",
                unit: "vials",
                essentiality: "critical_essential",
                requires_cold_chain: false,
                unit_cost_inr: 48,
                current_stock: 42,
                earliest_expiry: "2026-12-26",
                avg_daily_demand: 32,
                predicted_consumption: 224,
                expected_replenishment: 0,
                open_po_total: 0,
                supplier_lead_time_days: 3,
                safety_stock: 32,
                lead_time_demand: 96,
                reorder_point: 128,
                projected_remaining_stock: -182,
                days_remaining: 1.3,
                predicted_shortage_date: "2026-12-09",
                supply_status: "Critical",
                recommended_action: "Arrange transfer",
                plain_explanation: "42 vials cover 1.3 days.",
                severity: "critical",
                contributing_factors: [],
                forecast_model: "EWMA",
                forecast_metrics: { mae: 1, rmse: 1, wape: 0.1 },
                baselines: [],
                daily_forecast: [32],
                forecast_dates: ["2026-12-08"],
                confidence_score: 88,
                confidence_level: "High",
                confidence_reasons: [],
                spike_detected: true,
                decision_card: { what_is_happening: "", affected_entity: "", why_it_matters: "", supporting_evidence: "", recommended_action: "", expected_benefit: "", risks_and_constraints: "", confidence_summary: "", if_no_action: "" },
              },
            ],
          }),
        };
      }
      if (url.includes("/api/redistribution/proposals")) {
        const payload = buildDemoPayload(demoStep);
        return { ok: true, json: async () => ({ policy: { emergency_auto_approval: false }, items: payload.proposal ? [payload.proposal] : [] }) };
      }
      if (url.includes("/api/redistribution/transfers")) return { ok: true, json: async () => [] };
      if (url.includes("/api/simulations/run")) {
        return {
          ok: true,
          json: async () => ({
            summary: { newly_escalated_to_high_critical: 1, baseline_counts: { critical: 2, high: 3 }, simulated_counts: { critical: 3, high: 4 } },
            changed_items: [],
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch;

    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Account and demo options/i })).toBeInTheDocument();
    });

    // Launch Guided Demo from account menu
    fireEvent.click(screen.getByRole("button", { name: /Account and demo options/i }));
    fireEvent.click(screen.getByRole("button", { name: /Guided Demo/i }));

    // Step 1: Floating dock opens on Overview and spotlights the dashboard metrics
    await waitFor(() => {
      const dock = screen.getByTestId("guided-demo-dock");
      expect(dock.className).toContain("max-h-[140px]");
      expect(screen.getByText(/1\. Healthy Stock Baseline/i)).toBeInTheDocument();
      expect(document.querySelector('[data-tour-target="demo-target-overview-kpis"]')).not.toBeNull();
    });

    // Step 2: Next Stage -> Sudden Demand Surge (42 vials)
    fireEvent.click(screen.getByRole("button", { name: /Next Stage/i }));
    await waitFor(() => {
      expect(screen.getByText(/2\. Sudden Demand Surge/i)).toBeInTheDocument();
      expect(screen.getByText("42 vials")).toBeInTheDocument();
    });

    // Step 3: Next Stage -> AI Stockout Warning -> auto-routes to Prevent Shortages & spotlights shortage row
    fireEvent.click(screen.getByRole("button", { name: /Next Stage/i }));
    await waitFor(() => {
      expect(screen.getByText(/3\. AI Stockout Warning/i)).toBeInTheDocument();
      const shortageRow = document.querySelector('[data-tour-target="demo-target-shortage-row"]');
      expect(shortageRow).not.toBeNull();
      expect(shortageRow?.className).toContain("ring-emerald-500");
    });

    // Step 4: Next Stage -> Smart Transfer Match -> auto-routes to Transfers & spotlights proposal card
    fireEvent.click(screen.getByRole("button", { name: /Next Stage/i }));
    await waitFor(() => {
      expect(screen.getByText(/4\. Smart Transfer Match/i)).toBeInTheDocument();
      const transferCard = document.querySelector('[data-tour-target="demo-target-transfer-card"]');
      expect(transferCard).not.toBeNull();
      expect(transferCard?.className).toContain("ring-emerald-500");
    });

    // Step 5: Next Stage -> Pharmacist Approval -> In Transit & Confirm Delivery
    fireEvent.click(screen.getByRole("button", { name: /Next Stage/i }));
    await waitFor(() => {
      expect(screen.getByText(/5\. Pharmacist Approval/i)).toBeInTheDocument();
      expect(screen.getByText("In Transit")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Confirm Delivery/i })).toBeInTheDocument();
    });

    // Step 6: Next Stage -> Delivery Confirmed -> opens the completed savings report
    fireEvent.click(screen.getByRole("button", { name: /Next Stage/i }));
    await waitFor(() => {
      expect(screen.getByText(/6\. Delivery Confirmed/i)).toBeInTheDocument();
      expect(screen.getByText("Net savings from completed workflows")).toBeInTheDocument();
      expect(screen.getByText(/Estimated Savings: ₹3,168/i)).toBeInTheDocument();
    });

    // Reset restores Step 1 baseline on Overview
    fireEvent.click(screen.getByRole("button", { name: /Reset Baseline/i }));
    await waitFor(() => {
      expect(screen.getByText(/1\. Healthy Stock Baseline/i)).toBeInTheDocument();
      expect(document.querySelector('[data-tour-target="demo-target-overview-kpis"]')).not.toBeNull();
    });

    // Minimize & Exit Demo
    fireEvent.click(screen.getByRole("button", { name: /Minimize walkthrough/i }));
    expect(screen.getByRole("button", { name: /Expand walkthrough/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Exit Demo/i }));
    expect(screen.queryByTestId("guided-demo-dock")).not.toBeInTheDocument();
  });

  it("executes closed-loop procurement ordering, opens dynamic PO receipt modal, and receives shipment", async () => {
    window.localStorage.clear();
    let orderPlaced = false;
    let orderReceived = false;

    const demoUser = {
      id: "USR-1",
      username: "admin_ananya",
      full_name: "Ananya Deshmukh",
      email: "admin@medisync.in",
      role: "network_admin",
      facility_id: null,
      is_demo_account: true,
      permissions: ["overview:read", "inventory:read", "procurement:read", "procurement:create", "alerts:read"],
    };

    const baseRec = {
      facility_id: "FAC-WGL-01",
      facility_name: "Kakatiya District Hospital - Warangal",
      facility_city: "Warangal",
      facility_state: "Telangana",
      medicine_id: "MED-RL-500",
      medicine_name: "Ringer Lactate 500ml IV",
      unit: "bottles",
      unit_cost_inr: 42,
      supplier_id: "SUP-2",
      supplier_name: "Deccan Parenterals Ltd.",
      supplier_lead_time_days: 6,
      current_stock: 52,
      recommended_reorder_date: "2026-12-08",
      suggested_quantity: 500,
      estimated_cost_inr: 21000,
      reason: "Stock (52 bottles incl. POs) is below reorder level (200 bottles); 6-day delivery.",
    };

    const createdPo = {
      id: "PO-2026-4821",
      po_id: "PO-2026-4821",
      po_number: "PO-2026-4821",
      facility_id: "FAC-WGL-01",
      facility_name: "Kakatiya District Hospital - Warangal",
      facility_city: "Warangal",
      facility_state: "Telangana",
      medicine_id: "MED-RL-500",
      medicine_name: "Ringer Lactate 500ml IV",
      unit: "bottles",
      supplier_name: "Deccan Parenterals Ltd.",
      quantity_ordered: 500,
      unit_cost_inr: 42,
      total_cost_inr: 21000,
      order_date: "2026-12-08",
      lead_time_days: 6,
      expected_delivery_date: "2026-12-14",
      status: "open",
      current_stock: 52,
      reason: baseRec.reason,
      is_simulated: true,
    };

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/auth/demo-login")) {
        return { ok: true, json: async () => ({ access_token: "test-token", user: demoUser }) };
      }
      if (url.includes("/api/auth/me")) {
        return { ok: true, json: async () => demoUser };
      }
      if (url.includes("/api/overview")) {
        return {
          ok: true,
          json: async () => ({
            ...mockOverview,
          }),
        };
      }
      if (url.includes("/api/alerts")) return { ok: true, json: async () => [] };
      if (url.includes("/api/demo/state")) {
        return { ok: true, json: async () => ({ is_active: false, current_step: 1, step_title: "", step_summary: "", target_facility_id: "FAC-VJA-01", target_medicine_id: "MED-CEFT-1G", snapshot: null }) };
      }
      if (url.includes("/api/procurement/recommendations")) {
        return {
          ok: true,
          json: async () => ({
            recommendations: orderPlaced ? [] : [baseRec],
            open_orders: orderPlaced
              ? [{ ...createdPo, status: orderReceived ? "received" : "open", current_stock: orderReceived ? 552 : 52 }]
              : [],
          }),
        };
      }
      if (url.endsWith("/api/procurement/orders") && init?.method === "POST") {
        orderPlaced = true;
        return { ok: true, json: async () => createdPo };
      }
      if (url.includes("/api/procurement/orders/PO-2026-4821/receive") && init?.method === "POST") {
        orderReceived = true;
        return {
          ok: true,
          json: async () => ({
            po_id: "PO-2026-4821",
            status: "received",
            facility_id: "FAC-WGL-01",
            facility_name: "Kakatiya District Hospital - Warangal",
            medicine_id: "MED-RL-500",
            medicine_name: "Ringer Lactate 500ml IV",
            unit: "bottles",
            quantity_received: 500,
            previous_stock: 52,
            new_stock: 552,
            resolved_alerts: ["ALT-1"],
          }),
        };
      }
      if (url.includes("/api/simulations/run")) {
        return {
          ok: true,
          json: async () => ({
            summary: { newly_escalated_to_high_critical: 1, baseline_counts: { critical: 2, high: 3 }, simulated_counts: { critical: 3, high: 4 } },
            changed_items: [],
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch;

    render(<App />);
    await waitFor(() => {
      expect(screen.getAllByRole("button", { name: /^More$/i }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole("button", { name: /^More$/i })[0]);
    await waitFor(() => {
      expect(screen.getByText(/Procurement/i)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText(/^Procurement$/i));

    await waitFor(() => {
      expect(
        screen.getByText(/Track incoming deliveries and approve suggested vendor orders before facilities run low\./i)
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Place Order/i })).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: /Simulate Order/i })).not.toBeInTheDocument();

    // Place Order -> opens PO Receipt modal immediately
    fireEvent.click(screen.getByRole("button", { name: /Place Order/i }));
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(screen.getByText("PURCHASE ORDER RECEIPT")).toBeInTheDocument();
      expect(screen.getByText("PO-2026-4821")).toBeInTheDocument();
      expect(screen.getByText("Deccan Parenterals Ltd.")).toBeInTheDocument();
      expect(screen.getByText("ORDER PLACED")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Download PDF/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Download Image \(PNG\)/i })).toBeInTheDocument();
    });

    // Close modal -> verify row transitioned to ORDERED with +500 on order, View Receipt, Receive Shipment
    fireEvent.click(screen.getAllByRole("button", { name: /^Close$/i })[0]);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByText(/\+500 on order/i)).toBeInTheDocument();
      expect(screen.getByText(/Ordered • PO-2026-4821/i)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /View Receipt/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Receive Shipment/i })).toBeInTheDocument();
    });

    // Receive Shipment -> shows Receiving..., updates row in place, shows floating toast with View in Inventory link
    fireEvent.click(screen.getByRole("button", { name: /Receive Shipment/i }));
    expect(screen.getByText(/Receiving\.\.\./i)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText(/Received • PO-2026-4821/i)).toBeInTheDocument();
      expect(screen.getByText(/✓ Added to Inventory/i)).toBeInTheDocument();
      expect(screen.getByText("552 bottles")).toBeInTheDocument();
      expect(screen.queryByText(/\+500 on order/i)).not.toBeInTheDocument();
      expect(screen.getByRole("status")).toHaveTextContent(
        /✓ Received 500 bottles for PO-2026-4821\. Updated Ringer Lactate 500ml IV stock at Kakatiya District Hospital - Warangal \(52 → 552\) in Inventory\./i
      );
    });

    // Click "View in Inventory" -> navigates to Inventory and filters for Ringer Lactate 500ml IV
    fireEvent.click(screen.getByRole("button", { name: /View in Inventory/i }));
    await waitFor(() => {
      expect(screen.getByText("Medicine Stock")).toBeInTheDocument();
      const invSearch = screen.getByPlaceholderText(/Search medicine or facility/i) as HTMLInputElement;
      expect(invSearch.value).toBe("Ringer Lactate 500ml IV");
    });
  });

  it("opens context-aware Order Replenishment and Monitor drawers in Prevent Shortages without navigating to More or losing filters", async () => {
    const poPosts: Array<{ url: string; body: unknown }> = [];
    const testUser = {
      id: "usr-admin-01",
      username: "admin_ananya",
      full_name: "Dr. Ananya Sharma",
      email: "ananya@medisync.demo",
      role: "network_admin",
      role_label: "Network Administrator",
      facility_id: null,
      facility_name: null,
      is_demo_account: true,
      permissions: ["overview:read", "inventory:read", "intelligence:read", "procurement:read", "procurement:create", "alerts:read", "simulations:run"],
    };
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/auth/demo-login")) return { ok: true, json: async () => ({ access_token: "test-token", user: testUser }) };
        if (url.includes("/api/auth/me")) return { ok: true, json: async () => testUser };
        if (url.includes("/api/auth/demo-accounts")) return { ok: true, json: async () => [] };
        if (url.includes("/api/overview")) return { ok: true, json: async () => mockOverview };
        if (url.includes("/api/alerts")) return { ok: true, json: async () => [] };
        if (url.includes("/api/procurement/expiry-rescue")) return { ok: true, json: async () => mockExpiry };
        if (url.includes("/api/inventory/data-quality")) return { ok: true, json: async () => ({ score: 95, open_count: 0, issues: [] }) };
        if (url.includes("/api/inventory/facilities")) {
          return {
            ok: true,
            json: async () => [
              { id: "FAC-DEL-DEP", name: "Ghaziabad Central Depot", facility_type: "Regional Depot", city: "Ghaziabad", state: "UP" },
            ],
          };
        }
        if (url.includes("/api/inventory/consumption")) {
          return {
            ok: true,
            json: async () => [
              { record_date: "2026-12-03", quantity_consumed: 4 },
              { record_date: "2026-12-04", quantity_consumed: 5 },
              { record_date: "2026-12-05", quantity_consumed: 4 },
              { record_date: "2026-12-06", quantity_consumed: 6 },
              { record_date: "2026-12-07", quantity_consumed: 5 },
              { record_date: "2026-12-08", quantity_consumed: 4 },
              { record_date: "2026-12-09", quantity_consumed: 5 },
            ],
          };
        }
        if (url.includes("/api/procurement/recommendations")) {
          return {
            ok: true,
            json: async () => ({
              recommendations: [
                {
                  facility_id: "FAC-PAT-02",
                  medicine_id: "MED-AMOX-500",
                  supplier_id: "SUP-01",
                  supplier_name: "Bharat Pharma Logistics",
                  supplier_lead_time_days: 4,
                  min_order_qty: 100,
                  suggested_quantity: 120,
                  estimated_cost_inr: 504,
                  reason: "Stock below target cycle.",
                },
              ],
            }),
          };
        }
        if (url.includes("/api/procurement/orders") && init?.method === "POST") {
          poPosts.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
          return {
            ok: true,
            json: async () => ({ id: "PO-2026-9001", po_number: "PO-2026-9001", status: "open" }),
          };
        }
        if (url.includes("/api/intelligence/crisis-radar")) {
          return {
            ok: true,
            json: async () => ({
              horizon_days: 7,
              total: 2,
              items: [
                {
                  facility_id: "FAC-PAT-02",
                  facility_name: "Barh Block PHC",
                  facility_type: "PHC",
                  city: "Patna Rural",
                  state: "Bihar",
                  region: "East",
                  equity_weight: 1.5,
                  has_cold_chain: false,
                  medicine_id: "MED-AMOX-500",
                  medicine_code: "MED-AMOX-500",
                  medicine_name: "Amoxicillin 500mg Capsule",
                  category: "Antibiotic",
                  unit: "capsules",
                  essentiality: "essential",
                  requires_cold_chain: false,
                  unit_cost_inr: 4.2,
                  current_stock: 89,
                  avg_daily_demand: 4.5,
                  predicted_consumption: 32,
                  expected_replenishment: 0,
                  open_po_total: 0,
                  supplier_lead_time_days: 4,
                  safety_stock: 22,
                  lead_time_demand: 18,
                  reorder_point: 40,
                  projected_remaining_stock: 57,
                  days_remaining: 20,
                  predicted_shortage_date: null,
                  supply_status: "Watch",
                  recommended_action: "Order replenishment",
                  plain_explanation: "Stock is above min safe but below cycle target.",
                  severity: "moderate",
                  contributing_factors: ["Lead time 4 days"],
                  forecast_model: "Moving Average (7d)",
                  forecast_metrics: { mae: 1.0, rmse: 1.2, wape: 0.1 },
                  baselines: [],
                  daily_forecast: [4, 5, 4, 5, 4, 5, 4],
                  forecast_dates: ["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16"],
                  confidence_score: 88,
                  confidence_level: "High",
                  confidence_reasons: ["Stable history"],
                  spike_detected: false,
                  decision_card: {
                    what_is_happening: "Watch level",
                    affected_entity: "Barh Block PHC",
                    why_it_matters: "Essential antibiotic",
                    supporting_evidence: "89 capsules left",
                    recommended_action: "Order replenishment",
                    expected_benefit: "Prevents stockout",
                    risks_and_constraints: "None",
                    confidence_summary: "High",
                    if_no_action: "Buffer narrows",
                  },
                },
                {
                  facility_id: "FAC-NAG-01",
                  facility_name: "Vidarbha District Hospital",
                  facility_type: "District",
                  city: "Nagpur",
                  state: "Maharashtra",
                  region: "West",
                  equity_weight: 1.0,
                  has_cold_chain: true,
                  medicine_id: "MED-DOP-40",
                  medicine_code: "MED-DOP-40",
                  medicine_name: "Dopamine 40mg/ml Injection",
                  category: "Critical Care",
                  unit: "ampoules",
                  essentiality: "critical",
                  requires_cold_chain: false,
                  unit_cost_inr: 28,
                  current_stock: 109,
                  avg_daily_demand: 3.2,
                  predicted_consumption: 22,
                  expected_replenishment: 0,
                  open_po_total: 0,
                  supplier_lead_time_days: 3,
                  safety_stock: 23,
                  lead_time_demand: 10,
                  reorder_point: 33,
                  projected_remaining_stock: 87,
                  days_remaining: 34,
                  predicted_shortage_date: null,
                  supply_status: "Healthy",
                  recommended_action: "Monitor",
                  plain_explanation: "Healthy stock level.",
                  severity: "low",
                  contributing_factors: [],
                  forecast_model: "Moving Average (7d)",
                  forecast_metrics: { mae: 0.6, rmse: 0.8, wape: 0.08 },
                  baselines: [],
                  daily_forecast: [3, 3, 3, 4, 3, 3, 3],
                  forecast_dates: ["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16"],
                  confidence_score: 91,
                  confidence_level: "High",
                  confidence_reasons: ["Consistent usage"],
                  spike_detected: false,
                  decision_card: {
                    what_is_happening: "Healthy stock",
                    affected_entity: "Vidarbha District Hospital",
                    why_it_matters: "Critical care",
                    supporting_evidence: "109 ampoules",
                    recommended_action: "Monitor",
                    expected_benefit: "Maintain buffer",
                    risks_and_constraints: "None",
                    confidence_summary: "High",
                    if_no_action: "Normal consumption",
                  },
                },
              ],
            }),
          };
        }
        return { ok: true, json: async () => ({}) };
      }
    ) as unknown as typeof fetch;

    render(<App />);
    await waitFor(() => {
      expect(screen.getAllByRole("button", { name: /^Prevent Shortages$/i }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole("button", { name: /^Prevent Shortages$/i })[0]);
    await waitFor(() => {
      expect(screen.getByText("Amoxicillin 500mg Capsule")).toBeInTheDocument();
      expect(screen.getByText("Dopamine 40mg/ml Injection")).toBeInTheDocument();
    });

    // Apply a search filter to verify it stays intact across drawer open/close
    const searchInput = screen.getByPlaceholderText(/Search medicine or facility/i) as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: "Amoxicillin" } });
    expect(screen.queryByText("Dopamine 40mg/ml Injection")).not.toBeInTheDocument();

    // Click "Order replenishment ->" button: must open Order Replenishment drawer, NOT navigate to More, NOT open Compare Action Options
    fireEvent.click(screen.getByRole("button", { name: /Order replenishment/i }));
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Order Replenishment" })).toBeInTheDocument();
    });
    expect(screen.queryByText(/Compare Action Options/i)).not.toBeInTheDocument();
    const orderDialog = screen.getByRole("dialog");
    expect(within(orderDialog).getByText(/89 capsules/i)).toBeInTheDocument();
    expect(within(orderDialog).getByText(/22 capsules/i)).toBeInTheDocument();

    await waitFor(() => {
      const qtyInput = screen.getByLabelText(/Suggested Order Quantity/i) as HTMLInputElement;
      expect(qtyInput.value).toBe("120");
    });

    const sourceSelect = screen.getByLabelText(/Supplier \/ Source Warehouse/i) as HTMLSelectElement;
    expect(sourceSelect).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Submit Order/i }));
    await waitFor(() => {
      expect(poPosts.length).toBe(1);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByRole("status")).toHaveTextContent(/PO-2026-9001/);
      expect(screen.getByText("Order placed")).toBeInTheDocument();
    });

    // Filter must remain intact
    expect(searchInput.value).toBe("Amoxicillin");

    // Clear search and test "Monitor ->" on Dopamine
    fireEvent.change(searchInput, { target: { value: "Dopamine" } });
    fireEvent.click(screen.getByRole("button", { name: /^Monitor$/i }));
    await waitFor(() => {
      const monitorDialog = screen.getByRole("dialog");
      expect(within(monitorDialog).getByText(/Select any row to read why/i)).toBeInTheDocument();
      expect(within(monitorDialog).getByText(/Daily Burn Rate/i)).toBeInTheDocument();
      expect(within(monitorDialog).getByText(/~3\.2 ampoules\/day/i)).toBeInTheDocument();
      expect(within(monitorDialog).getByText(/Projected Stockout/i)).toBeInTheDocument();
      expect(within(monitorDialog).getByText(/34 days/i)).toBeInTheDocument();
      expect(within(monitorDialog).getByText(/Stock Trend \(14-Day Window\)/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/Compare Action Options/i)).not.toBeInTheDocument();

    // Toggle custom low-stock watch alert
    const watchSwitch = screen.getByRole("switch", { name: /Toggle custom low-stock watch alert/i });
    expect(watchSwitch).toHaveAttribute("aria-checked", "false");
    fireEvent.click(watchSwitch);
    expect(watchSwitch).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText(/Watch alert active/i)).toBeInTheDocument();

    // Close drawer and verify filter is still intact
    fireEvent.click(screen.getByRole("button", { name: /^Done$/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(searchInput.value).toBe("Dopamine");
    expect(screen.getByText("Watch alert")).toBeInTheDocument();
  });

  it("opens DataQualityDrawer on Inventory > Checks card/Open badge/Fix click and resolves issues", async () => {
    const testUser = {
      id: "usr-admin-01",
      username: "admin_ananya",
      full_name: "Dr. Ananya Sharma",
      email: "ananya@medisync.demo",
      role: "network_admin",
      role_label: "Network Administrator",
      facility_id: null,
      facility_name: null,
      is_demo_account: true,
      permissions: ["overview:read", "inventory:read", "data_quality:resolve", "alerts:read"],
    };

    let dqState = {
      score: 91.5,
      open_count: 2,
      issues: [
        {
          id: "DQ-1",
          issue_type: "missing_consumption_history",
          severity: "moderate",
          facility_id: "FAC-LKO-01",
          medicine_id: "MED-MET-500",
          facility_name: "Gomti Medical Institute - Lucknow",
          medicine_name: "Metformin 500mg Tablet",
          description: "Metformin 500mg Tablet at Gomti Medical Institute - Lucknow has 3 missing consumption reporting days within the last 60 days.",
          suggested_fix: "Verify dispensing register for unlogged days or approve median imputation.",
          status: "open",
        },
        {
          id: "DQ-2",
          issue_type: "unusual_consumption_spike",
          severity: "low",
          facility_id: "FAC-CHD-01",
          medicine_id: "MED-CIP-500",
          facility_name: "Shivalik Regional Hospital - Chandigarh",
          medicine_name: "Ciprofloxacin 500mg Tablet",
          description: "Unusual single-day consumption spike (121 vs median 27.1) for Ciprofloxacin 500mg Tablet at Shivalik Regional Hospital - Chandigarh on 2026-11-30.",
          suggested_fix: "Confirm whether spike reflects an outbreak/camp event or a data-entry typo.",
          status: "open",
        },
      ],
    };

    const resolvePayloads: Array<{ url: string; body: unknown }> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/auth/demo-login")) return { ok: true, json: async () => ({ access_token: "test-token", user: testUser }) };
      if (url.includes("/api/auth/me")) return { ok: true, json: async () => testUser };
      if (url.includes("/api/auth/demo-accounts")) return { ok: true, json: async () => [] };
      if (url.includes("/api/overview")) return { ok: true, json: async () => mockOverview };
      if (url.includes("/api/alerts")) return { ok: true, json: async () => [] };
      if (url.includes("/api/inventory/balances")) return { ok: true, json: async () => ({ total: 0, items: [] }) };
      if (url.includes("/api/inventory/movements")) return { ok: true, json: async () => [] };
      if (url.includes("/api/procurement/expiry-rescue")) return { ok: true, json: async () => mockExpiry };
      if (url.includes("/api/inventory/data-quality/") && url.includes("/resolve") && init?.method === "POST") {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        resolvePayloads.push({ url, body });
        const targetId = url.includes("DQ-1") ? "DQ-1" : "DQ-2";
        dqState = {
          ...dqState,
          score: dqState.score + 4,
          open_count: dqState.open_count - 1,
          issues: dqState.issues.map((iss) =>
            iss.id === targetId ? { ...iss, status: "resolved" } : iss
          ),
        };
        return { ok: true, json: async () => dqState };
      }
      if (url.includes("/api/inventory/data-quality")) return { ok: true, json: async () => dqState };
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch;

    render(<App />);
    await waitFor(() => {
      expect(screen.getAllByRole("button", { name: /^Inventory$/i }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole("button", { name: /^Inventory$/i })[0]);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Checks \(2\)/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /Checks \(2\)/i }));
    await waitFor(() => {
      expect(screen.getByText(/Metformin 500mg Tablet at Gomti Medical Institute/i)).toBeInTheDocument();
      expect(screen.getByText(/Ciprofloxacin 500mg Tablet at Shivalik Regional Hospital/i)).toBeInTheDocument();
    });

    // Click the "Open" badge button on the first issue
    fireEvent.click(screen.getByRole("button", { name: /Open resolution drawer for missing_consumption_history/i }));
    await waitFor(() => {
      const dialog = screen.getByRole("dialog");
      expect(within(dialog).getByText("Missing Consumption Reporting")).toBeInTheDocument();
      expect(within(dialog).getByRole("button", { name: /Approve median imputation/i })).toBeInTheDocument();
      expect(within(dialog).getByRole("button", { name: /Log missing days/i })).toBeInTheDocument();
    });

    // Resolve first issue
    fireEvent.click(screen.getByRole("button", { name: /Approve median imputation/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Checks \(1\)/i })).toBeInTheDocument();
      expect(screen.getAllByRole("button", { name: /^Fix$/i }).length).toBe(1);
    });
    expect(resolvePayloads[0].body).toMatchObject({ resolution_action: "acknowledge_and_impute" });

    // Click the second check card itself
    fireEvent.click(screen.getByText(/Unusual single-day consumption spike/i));
    await waitFor(() => {
      const dialog = screen.getByRole("dialog");
      expect(within(dialog).getByText("Unusual Consumption Spike")).toBeInTheDocument();
      expect(within(dialog).getByRole("button", { name: /Confirm outbreak\/camp event/i })).toBeInTheDocument();
      expect(within(dialog).getByRole("button", { name: /Correct data-entry typo/i })).toBeInTheDocument();
    });

    // Resolve second issue
    fireEvent.click(screen.getByRole("button", { name: /Confirm outbreak\/camp event/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Checks \(0\)/i })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Fix$/i })).not.toBeInTheDocument();
    });
  });

  it("shows immediate Acknowledge/Resolve feedback and bottom-left cross-tab toast in Alerts drawer and More > Alerts", async () => {
    const testUser = {
      id: "usr-admin-01",
      username: "admin_ananya",
      full_name: "Dr. Ananya Sharma",
      email: "ananya@medisync.demo",
      role: "network_admin",
      role_label: "Network Administrator",
      facility_id: null,
      facility_name: null,
      is_demo_account: true,
      permissions: ["overview:read", "inventory:read", "redistribution:read", "alerts:read", "alerts:resolve"],
    };

    const mockAlertsList = [
      {
        id: "ALT-TR-1",
        category: "transfer",
        severity: "low",
        facility_id: "FAC-PAT-01",
        medicine_id: "MED-ART-20",
        title: "Pending Transfer Approval (67 tablets)",
        message: "Artemether-Lumefantrine awaiting authorization.",
        status: "active",
        created_at: "2026-12-09T10:00:00Z",
      },
      {
        id: "ALT-DQ-1",
        category: "data_quality",
        severity: "low",
        facility_id: "FAC-PUN-01",
        medicine_id: "MED-OND-4",
        title: "Data Quality Issue: Missing Batch Identifier",
        message: "Batch BAT-00421 missing traceable batch number.",
        status: "active",
        created_at: "2026-12-09T10:05:00Z",
      },
    ];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/demo-login")) return { ok: true, json: async () => ({ access_token: "test-token", user: testUser }) };
      if (url.includes("/api/auth/me")) return { ok: true, json: async () => testUser };
      if (url.includes("/api/auth/demo-accounts")) return { ok: true, json: async () => [] };
      if (url.includes("/api/overview")) return { ok: true, json: async () => mockOverview };
      if (url.includes("/api/alerts/") && url.includes("/status")) return { ok: true, json: async () => ({ status: "ok" }) };
      if (url.includes("/api/alerts")) return { ok: true, json: async () => mockAlertsList };
      if (url.includes("/api/redistribution/proposals")) return { ok: true, json: async () => [] };
      if (url.includes("/api/redistribution/transfers")) return { ok: true, json: async () => [] };
      if (url.includes("/api/admin/auto-approval")) return { ok: true, json: async () => ({ enabled: false }) };
      if (url.includes("/api/admin/settings")) return { ok: true, json: async () => ({ emergency_auto_approval: false, auto_approval_max_units: 800, min_transfer_shelf_life_days: 14 }) };
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch;

    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Toggle notifications/i })).toBeInTheDocument();
    });

    // Open Alerts drawer from top-right bell
    fireEvent.click(screen.getByRole("button", { name: /Toggle notifications/i }));
    await waitFor(() => {
      expect(screen.getByText("Alerts (2)")).toBeInTheDocument();
      expect(screen.getByText("Pending Transfer Approval (67 tablets)")).toBeInTheDocument();
    });

    // Acknowledge first alert -> button disables and displays "✓ Acknowledged"
    const ackButtons = screen.getAllByRole("button", { name: /^Acknowledge$/i });
    fireEvent.click(ackButtons[0]);
    await waitFor(() => {
      const ackedBtn = screen.getByRole("button", { name: /✓ Acknowledged/i });
      expect(ackedBtn).toBeDisabled();
    });

    // Resolve first alert -> shows Resolving..., transitions to RESOLVED + Resolved just now, decrements Alerts (1), shows bottom-left toast
    const resolveButtons = screen.getAllByRole("button", { name: /Resolve/i });
    fireEvent.click(resolveButtons[0]);
    expect(screen.getByText(/Resolving\.\.\./i)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText("Alerts (1)")).toBeInTheDocument();
      expect(screen.getByText("RESOLVED")).toBeInTheDocument();
      expect(screen.getByText(/Resolved just now/i)).toBeInTheDocument();
      expect(screen.getByRole("status")).toHaveTextContent(
        /✓ Transfer approved \(67 tablets\)\. Moved to In-Transit in the Transfers tab\./i
      );
      expect(screen.getByRole("button", { name: /View in Transfers/i })).toBeInTheDocument();
    });
  });

  it("handles API error states, empty alerts drawer, and role-switching UI updates", async () => {
    const adminUser = {
      id: "usr-admin-01",
      username: "admin_ananya",
      full_name: "Dr. Ananya Sharma",
      email: "ananya@medisync.demo",
      role: "network_admin",
      role_label: "Network Administrator",
      facility_id: null,
      facility_name: null,
      is_demo_account: true,
      permissions: ["overview:read", "inventory:read", "alerts:read"],
    };
    const pharmUser = {
      id: "usr-pharm-01",
      username: "pharm_meera",
      full_name: "Meera Nair",
      email: "meera@medisync.demo",
      role: "pharmacist",
      role_label: "Pharmacist",
      facility_id: "FAC-BLR-01",
      facility_name: "Kaveri Institute",
      is_demo_account: true,
      permissions: ["overview:read", "inventory:read", "alerts:read"],
    };

    let overviewShouldFail = true;
    let currentUser: typeof adminUser | typeof pharmUser = adminUser;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/auth/demo-login")) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        currentUser = body.username === "pharm_meera" ? pharmUser : adminUser;
        return { ok: true, json: async () => ({ access_token: `token-${currentUser.username}`, user: currentUser }) };
      }
      if (url.includes("/api/auth/me")) return { ok: true, json: async () => currentUser };
      if (url.includes("/api/auth/demo-accounts")) return { ok: true, json: async () => [] };
      if (url.includes("/api/alerts")) return { ok: true, json: async () => [] };
      if (url.includes("/api/overview")) {
        if (overviewShouldFail) {
          return { ok: false, status: 500, json: async () => ({ detail: "Simulated overview outage" }) };
        }
        return { ok: true, json: async () => mockOverview };
      }
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch;

    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/Simulated overview outage/i);
    });

    // Retry succeeds and loads Overview
    overviewShouldFail = false;
    fireEvent.click(screen.getByRole("button", { name: /Try again/i }));
    await waitFor(() => {
      expect(screen.getByText("Healthcare facilities monitored")).toBeInTheDocument();
    });

    // Empty alerts drawer shows 0 count and empty state
    fireEvent.click(screen.getByRole("button", { name: /Toggle notifications/i }));
    await waitFor(() => {
      expect(screen.getByText("Alerts (0)")).toBeInTheDocument();
      expect(screen.getByText(/No active alerts\./i)).toBeInTheDocument();
    });
    fireEvent.keyDown(window, { key: "Escape" });

    // Role switcher updates active user to Pharmacist Meera Nair
    fireEvent.click(screen.getByRole("button", { name: /Account and demo options/i }));
    const roleSelect = await waitFor(() => screen.getByLabelText(/Switch Role/i));
    fireEvent.change(roleSelect, { target: { value: "pharm_meera" } });
    await waitFor(() => {
      expect(screen.getByText(/Meera/i)).toBeInTheDocument();
    });
  });
});
