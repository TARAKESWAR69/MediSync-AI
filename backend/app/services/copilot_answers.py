"""Deterministic supply planning answers and the evidence cited for each intent."""

from typing import Any

from app.services.copilot_query import clean_facility_name
from app.services.expiry_rescue import analyze_expiry_rescue
from app.services.impact import calculate_impact_metrics
from app.services.procurement import get_procurement_recommendations
from app.services.redistribution import ACTIVE_TRANSFER_STATUSES, get_policy_settings, list_proposals


Rows = list[dict[str, Any]]
Answer = tuple[str, Rows]


def _matches_inventory_scope(
    row: dict[str, Any],
    *,
    facility: dict[str, Any] | None,
    medicine: dict[str, Any] | None,
    category: str | None,
    region: str | None,
) -> bool:
    """Apply the shared facility, medicine, category, and region filters."""
    return (
        (not facility or row["facility_id"] == facility["id"])
        and (not medicine or row["medicine_id"] == medicine["id"])
        and (not category or row["category"].lower() == category.lower())
        and (not region or row.get("region", "").lower() == region.lower())
    )


def greeting_or_help(risks: Rows, facilities: Rows, medicines: Rows, horizon: int) -> Answer:
    citations: Rows = []
    proposals = list_proposals(limit=20)
    pending_props = [p for p in proposals if p["status"] in ACTIVE_TRANSFER_STATUSES]
    crit_count = sum(1 for r in risks if r["severity"] == "critical")
    high_count = sum(1 for r in risks if r["severity"] == "high")
    answer = (
        f"Hello! I am MediFlow Copilot, your supply-chain assistant for MediSync AI.\n"
        f"Right now across {len(facilities)} facilities and {len(medicines)} essential medicines ({horizon}-day horizon): "
        f"{crit_count} critical and {high_count} high stockout alerts are active, with {len(pending_props)} pending transfer proposals.\n\n"
        f"You can ask me about:\n"
        f"• Critical shortages (e.g., \"Which hospitals may run out of antibiotics in 3 days?\")\n"
        f"• Specific hospitals or medicines (e.g., \"Check stock at Krishna Valley CHC\" or \"How much Amoxicillin is available?\")\n"
        f"• Pending transfers, surplus donors, near-expiry rescue batches, or weekly procurement."
    )
    citations.append({"type": "network_summary", "facilities": len(facilities), "critical": crit_count})
    return answer, citations


def risk_explanation(
    risks: Rows,
    matched_fac: dict[str, Any] | None,
    matched_med: dict[str, Any] | None,
    horizon: int,
) -> Answer:
    citations: Rows = []
    filtered = [
        r for r in risks
        if (not matched_fac or r["facility_id"] == matched_fac["id"])
        and (not matched_med or r["medicine_id"] == matched_med["id"])
    ]
    at_risk = [r for r in filtered if r["severity"] in ("critical", "high", "moderate")] or filtered[:3]
    top = at_risk[:5]
    lines = []
    for r in top:
        lines.append(
            f"• {clean_facility_name(r['facility_name'])} — {r['medicine_name']}: {r['severity'].upper()} risk "
            f"({r['current_stock']} {r['unit']} usable, ~{r['days_remaining']} days remaining, "
            f"safety stock {r['safety_stock']} {r['unit']}, lead time {r['supplier_lead_time_days']} days). "
            f"Reason: {r['contributing_factors'][0]} Confidence: {r['confidence_level']} ({r['confidence_score']}/100)."
        )
        citations.append({
            "type": "risk_assessment",
            "facility_id": r["facility_id"],
            "medicine_id": r["medicine_id"],
            "severity": r["severity"],
            "current_stock": r["current_stock"],
        })
    answer = (
        f"Root-cause analysis over a {horizon}-day horizon:\n" + "\n".join(lines)
        if lines
        else "No matching facility-medicine records found for that query."
    )
    return answer, citations


def expiry_rescue() -> Answer:
    citations: Rows = []
    exp = analyze_expiry_rescue(within_days=45)
    top_batches = exp["batches"][:5]
    lines = [
        f"• {b['medicine_name']} batch {b['batch_number']} at {clean_facility_name(b['facility_name'])}: "
        f"{b['at_risk_wastage_units']} {b['unit']} at wastage risk (expires in {b['days_to_expiry']} days). "
        + (
            f"Transferring {b['potential_rescue_units']} {b['unit']} to {clean_facility_name(b['recommended_recipient']['facility_name'])} could save ₹{b['potential_value_saved_inr']:,.2f}."
            if b["recommended_recipient"]
            else "No eligible nearby recipient identified yet."
        )
        for b in top_batches
    ]
    for b in top_batches:
        citations.append({"type": "expiry_batch", "batch_id": b["batch_id"], "days_to_expiry": b["days_to_expiry"]})
    answer = (
        f"Expiry Rescue Summary (45-day window): {exp['total_batches_flagged']} batches flagged, "
        f"{exp['potential_rescuable_units']} units potentially rescuable (est. ₹{exp['potential_value_saved_inr']:,.2f}); "
        f"{exp['completed_rescued_units']} units already rescued via completed transfers.\n"
        + ("\n".join(lines) if lines else "No near-expiry excess batches detected.")
    )
    return answer, citations


def transferable_surplus(
    risks: Rows,
    matched_fac: dict[str, Any] | None,
    matched_med: dict[str, Any] | None,
    matched_cat: str | None,
    matched_region: str | None,
    horizon: int,
) -> Answer:
    citations: Rows = []
    surplus_list = [
        {
            "facility_id": r["facility_id"],
            "facility_name": clean_facility_name(r["facility_name"]),
            "city": r["city"],
            "medicine_id": r["medicine_id"],
            "medicine_name": r["medicine_name"],
            "unit": r["unit"],
            "surplus": int(r["current_stock"] - r["predicted_consumption"] - r["safety_stock"]),
            "current_stock": r["current_stock"],
            "safety_stock": r["safety_stock"],
        }
        for r in risks
        if (r["current_stock"] - r["predicted_consumption"] - r["safety_stock"]) >= 20
        and _matches_inventory_scope(
            r, facility=matched_fac, medicine=matched_med,
            category=matched_cat, region=matched_region,
        )
    ]
    surplus_list.sort(key=lambda x: -x["surplus"])
    top = surplus_list[:6]
    lines = [
        f"• {s['facility_name']} ({s['city']}) — {s['medicine_name']}: "
        f"{s['surplus']} {s['unit']} safe transferable surplus (on-hand {s['current_stock']}, safety stock {s['safety_stock']})."
        for s in top
    ]
    for s in top:
        citations.append({"type": "surplus", "facility_id": s["facility_id"], "medicine_id": s["medicine_id"], "surplus": s["surplus"]})
    answer = (
        f"Top facilities with safe surplus above {horizon}-day demand + safety stock ({len(surplus_list)} total pairs):\n"
        + ("\n".join(lines) if lines else "No surplus pairs match that filter.")
    )
    return answer, citations


def procurement(matched_fac: dict[str, Any] | None, matched_med: dict[str, Any] | None) -> Answer:
    citations: Rows = []
    proc = get_procurement_recommendations()
    recs = [
        r for r in proc["recommendations"]
        if (not matched_fac or r["facility_id"] == matched_fac["id"])
        and (not matched_med or r["medicine_id"] == matched_med["id"])
    ][:6]
    lines = [
        f"• [{r['priority'].upper()}] {clean_facility_name(r['facility_name'])} — {r['medicine_name']}: "
        f"Suggested order {r['suggested_quantity']} {r['unit']} from {r['supplier_name']} "
        f"(lead time {r['supplier_lead_time_days']}d, net position {r['net_position']} < ROP {r['reorder_point']})."
        for r in recs
    ]
    for r in recs:
        citations.append({"type": "procurement", "facility_id": r["facility_id"], "medicine_id": r["medicine_id"], "qty": r["suggested_quantity"]})
    answer = (
        f"Procurement Intelligence ({len(proc['recommendations'])} recommendations, open POs accounted for):\n"
        + ("\n".join(lines) if lines else "No procurement recommendations match that filter.")
    )
    return answer, citations


def impact_and_redistribution() -> Answer:
    citations: Rows = []
    imp = calculate_impact_metrics()
    comp = imp["completed_impact"]
    pot = imp["potential_impact"]
    answer = (
        f"Impact Summary (Simulated Decision Support):\n"
        f"• Completed workflows: {comp['simulated_transfers_completed']} transfer(s) completed, "
        f"{comp['units_redistributed']} units redistributed, {comp['expiry_wastage_avoided_units']} near-expiry units rescued, "
        f"estimated emergency procurement premium avoided ₹{comp['emergency_procurement_premium_avoided_inr']:,.2f}.\n"
        f"• Potential impact in queue: {pot['active_proposals_count']} active proposal(s) covering "
        f"{pot['potential_units_to_redistribute']} units (est. medicine value ₹{pot['potential_medicine_value_inr']:,.2f}) "
        f"plus {pot['potential_expiry_rescue_units']} units flagged for expiry rescue (₹{pot['potential_expiry_value_saved_inr']:,.2f}).\n"
        f"Note: Potential savings are realized only when proposals are approved and executed."
    )
    citations.append({"type": "impact", "completed_transfers": comp["simulated_transfers_completed"], "active_proposals": pot["active_proposals_count"]})
    return answer, citations


def transfers_queue(
    matched_fac: dict[str, Any] | None,
    matched_med: dict[str, Any] | None,
) -> Answer:
    citations: Rows = []
    proposals = list_proposals(limit=20)
    filtered_props = [
        p for p in proposals
        if (not matched_fac or p["donor_facility_id"] == matched_fac["id"] or p["recipient_facility_id"] == matched_fac["id"])
        and (not matched_med or p["medicine_id"] == matched_med["id"])
    ]
    active = [p for p in filtered_props if p["status"] in ACTIVE_TRANSFER_STATUSES]
    top = (active or filtered_props)[:6]
    lines = [
        f"• [{p['status'].replace('_', ' ').upper()}] {p['medicine_name']} ({p['proposed_quantity']} {p['unit']}): "
        f"{clean_facility_name(p['donor_facility_name'])} → {clean_facility_name(p['recipient_facility_name'])} ({p['distance_km']} km)."
        for p in top
    ]
    for p in top:
        citations.append({"type": "transfer_proposal", "proposal_id": p["id"], "status": p["status"]})
    answer = (
        f"Transfer Queue ({len(active)} active of {len(filtered_props)} shown):\n"
        + ("\n".join(lines) if lines else "No transfer proposals match that filter.")
    )
    return answer, citations


def alerts(active_alerts: Rows) -> Answer:
    citations: Rows = []
    top_alerts = active_alerts[:6]
    lines = [
        f"• [{al['severity'].upper()} · {al['status']}] {al['title']} — {al['message']}"
        for al in top_alerts
    ]
    for al in top_alerts:
        citations.append({"type": "alert", "alert_id": al["id"], "severity": al["severity"]})
    answer = (
        f"Active Network Alerts ({len(active_alerts)} unresolved):\n"
        + ("\n".join(lines) if lines else "No active unresolved alerts.")
    )
    return answer, citations


def methodology() -> Answer:
    citations: Rows = []
    policy = get_policy_settings()
    answer = (
        "MediSync AI Supply Intelligence Rules:\n"
        "• Forecasting: Evaluates daily consumption using Moving Average (7d), Weighted Moving Average, Exponential Smoothing, Day-of-Week Seasonal Adjustment, and Ridge Autoregression, selecting the lowest holdout error model.\n"
        "• Safety Stock: max(2 × Avg Daily Demand, z × σ_d × √LeadTime), with z = 1.65 (critical essential), 1.28 (essential), 1.04 (supportive).\n"
        "• Reorder Point (ROP): (Avg Daily Demand × Lead Time) + Safety Stock, factoring in open purchase orders.\n"
        "• FEFO & Transfers: Donor batches are prioritized earliest-expiry-first while strictly protecting donor safety stock.\n"
        f"• Emergency Auto-Approval: Currently {'ON' if policy.get('emergency_auto_approval') else 'OFF'} (cap {policy.get('auto_approval_max_units', 800)} units, min shelf life {policy.get('min_transfer_shelf_life_days', 14)} days)."
    )
    citations.append({"type": "policy", "emergency_auto_approval": bool(policy.get("emergency_auto_approval"))})
    return answer, citations


def stockout_risks(
    risks: Rows,
    matched_fac: dict[str, Any] | None,
    matched_med: dict[str, Any] | None,
    matched_cat: str | None,
    matched_region: str | None,
    horizon: int,
    ql: str,
) -> Answer:
    citations: Rows = []
    levels = {"critical"} if "critical" in ql and "high" not in ql else {"critical", "high"}
    filtered = [
        r for r in risks
        if r["severity"] in levels
        and _matches_inventory_scope(
            r, facility=matched_fac, medicine=matched_med,
            category=matched_cat, region=matched_region,
        )
    ]
    if horizon <= 3:
        filtered = [r for r in filtered if r["days_remaining"] <= horizon + 0.5 or r["severity"] == "critical"]
    top = filtered[:6]
    lines = [
        f"• [{r['severity'].upper()}] {clean_facility_name(r['facility_name'])} ({r['city']}) — {r['medicine_name']}: "
        f"{r['current_stock']} {r['unit']} usable (~{r['days_remaining']} days left vs {r['supplier_lead_time_days']}d lead time; confidence {r['confidence_level']})."
        for r in top
    ]
    for r in top:
        citations.append({"type": "risk", "facility_id": r["facility_id"], "medicine_id": r["medicine_id"], "severity": r["severity"]})
    crit_count = sum(1 for r in risks if r["severity"] == "critical")
    high_count = sum(1 for r in risks if r["severity"] == "high")
    answer = (
        f"Predictive Crisis Radar ({horizon}-day horizon): {crit_count} Critical and {high_count} High risk facility-medicine positions across the network.\n"
        + ("\n".join(lines) if lines else "No critical or high stockout risks match your filter.")
    )
    return answer, citations


def medicine_stock(
    risks: Rows,
    medicines: Rows,
    matched_fac: dict[str, Any] | None,
    matched_med: dict[str, Any] | None,
    matched_cat: str | None,
    matched_region: str | None,
) -> Answer:
    citations: Rows = []
    med_risks = [
        r for r in risks
        if _matches_inventory_scope(
            r, facility=matched_fac, medicine=matched_med,
            category=matched_cat, region=matched_region,
        )
    ]
    if matched_med or matched_cat:
        med_risks.sort(key=lambda x: x["days_remaining"])
        total_qty = sum(r["current_stock"] for r in med_risks)
        unit = med_risks[0]["unit"] if med_risks else "units"
        low_items = med_risks[:4]
        lines = [
            f"• [{r['severity'].upper()}] {clean_facility_name(r['facility_name'])} ({r['city']}): {r['current_stock']} {r['unit']} (~{r['days_remaining']}d remaining)"
            for r in low_items
        ]
        for r in low_items:
            citations.append({"type": "medicine_balance", "facility_id": r["facility_id"], "medicine_id": r["medicine_id"], "stock": r["current_stock"]})
        label = matched_med["generic_name"] if matched_med else f"{matched_cat} medicines"
        answer = (
            f"{label} Stock Summary across {len(med_risks)} facility positions (Total usable stock: {total_qty:,} {unit}):\n"
            + ("\n".join(lines) if lines else "No matching inventory positions found.")
        )
    else:
        cats = sorted({m["category"] for m in medicines})
        crit_items = [r for r in risks if r["severity"] == "critical"][:5]
        for r in crit_items:
            citations.append({"type": "inventory_risk", "facility_id": r["facility_id"], "medicine_id": r["medicine_id"]})
        answer = (
            f"Network Inventory tracks {len(medicines)} essential medicines across {len(cats)} categories ({', '.join(cats[:6])}, ...).\n"
            f"Lowest-coverage items right now:\n"
            + "\n".join(
                f"• {r['medicine_name']} at {clean_facility_name(r['facility_name'])}: {r['current_stock']} {r['unit']} (~{r['days_remaining']}d left)"
                for r in crit_items
            )
        )
    return answer, citations


def facility_status(
    risks: Rows,
    facilities: Rows,
    matched_fac: dict[str, Any] | None,
    matched_region: str | None,
    horizon: int,
) -> Answer:
    citations: Rows = []
    if matched_fac:
        fac_risks = sorted([r for r in risks if r["facility_id"] == matched_fac["id"]], key=lambda x: x["days_remaining"])
        crit_f = sum(1 for r in fac_risks if r["severity"] == "critical")
        high_f = sum(1 for r in fac_risks if r["severity"] == "high")
        top = fac_risks[:6]
        lines = [
            f"• [{r['severity'].upper()}] {r['medicine_name']}: {r['current_stock']} {r['unit']} usable (~{r['days_remaining']}d remaining, safety stock {r['safety_stock']})."
            for r in top
        ]
        for r in top:
            citations.append({"type": "facility_stock", "facility_id": r["facility_id"], "medicine_id": r["medicine_id"], "severity": r["severity"]})
        answer = (
            f"{clean_facility_name(matched_fac['name'])} ({matched_fac['facility_type']}, {matched_fac['city']}, {matched_fac['state']}, {matched_fac['region']} Zone) — "
            f"Cold chain: {'Yes' if matched_fac['has_cold_chain'] else 'No'}, Daily patients: {matched_fac['daily_patient_load']}.\n"
            f"Risk profile ({horizon}d): {crit_f} critical, {high_f} high-risk medicines.\n"
            + ("\n".join(lines) if lines else "All tracked medicines are healthy.")
        )
    else:
        scoped_facs = [f for f in facilities if not matched_region or f["region"].lower() == matched_region.lower()]
        fac_status_lines = []
        for f in scoped_facs:
            fr = [r for r in risks if r["facility_id"] == f["id"]]
            c = sum(1 for r in fr if r["severity"] == "critical")
            h = sum(1 for r in fr if r["severity"] == "high")
            if c > 0 or h > 0:
                fac_status_lines.append((c, h, f"• {clean_facility_name(f['name'])} ({f['city']}, {f['region']}): {c} critical, {h} high risk."))
                citations.append({"type": "facility", "facility_id": f["id"], "critical": c, "high": h})
        fac_status_lines.sort(key=lambda x: (-x[0], -x[1]))
        region_label = f"{matched_region} region" if matched_region else "network"
        answer = (
            f"Facility Status ({len(scoped_facs)} facilities in {region_label}; {len(fac_status_lines)} needing attention):\n"
            + ("\n".join(x[2] for x in fac_status_lines[:6]) if fac_status_lines else "All facilities in this scope are currently healthy.")
        )
    return answer, citations


def network_overview(risks: Rows, facilities: Rows, medicines: Rows, horizon: int) -> Answer:
    citations: Rows = []
    proposals = list_proposals(limit=30)
    pending_props = [p for p in proposals if p["status"] in ACTIVE_TRANSFER_STATUSES]
    exp = analyze_expiry_rescue(within_days=30)
    crit_facs = len({r["facility_id"] for r in risks if r["severity"] == "critical"})
    crit_count = sum(1 for r in risks if r["severity"] == "critical")
    high_count = sum(1 for r in risks if r["severity"] == "high")
    answer = (
        f"MediSync AI Network Overview ({horizon}-day horizon):\n"
        f"• Monitored network: {len(facilities)} facilities, {len(medicines)} essential medicines ({crit_facs} facilities with critical shortages).\n"
        f"• Alerts: {crit_count} critical and {high_count} high-risk medicine positions.\n"
        f"• Transfers: {len(pending_props)} active transfer proposals ready for review/completion.\n"
        f"• Expiry prevention (30d): {exp['total_batches_flagged']} batches flagged (~₹{exp['potential_value_saved_inr']:,.2f} rescuable)."
    )
    citations.append({"type": "overview", "facilities": len(facilities), "critical": crit_count, "pending_transfers": len(pending_props)})
    return answer, citations


def general_clarification(risks: Rows, facilities: Rows) -> Answer:
    citations: Rows = []
    crit_count = sum(1 for r in risks if r["severity"] == "critical")
    proposals = list_proposals(limit=20)
    pending_props = [p for p in proposals if p["status"] in ACTIVE_TRANSFER_STATUSES]
    answer = (
        f"I'm MediFlow Copilot — I specialize in MediSync AI's live healthcare supply network "
        f"(medicine stock, shortage predictions, surplus transfers, near-expiry rescue, and procurement).\n\n"
        f"Current snapshot: {crit_count} critical shortage alerts and {len(pending_props)} pending transfer proposals across {len(facilities)} facilities.\n"
        f"Try asking:\n"
        f"• \"Show medicines with critical stockout risk.\"\n"
        f"• \"Which facilities have transferable surplus?\"\n"
        f"• \"What pending transfers are ready?\"\n"
        f"• \"How is Krishna Valley CHC doing?\""
    )
    citations.append({"type": "network_summary", "facilities": len(facilities), "critical": crit_count})
    return answer, citations
