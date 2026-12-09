"""MediFlow Copilot: Grounded natural-language supply-chain intelligence assistant.

Supports a private server-side Primary Gemini API key + 2 Fallback API keys
configured via environment variables (`GEMINI_API_KEY`, `GEMINI_API_KEY_FALLBACK_1`,
`GEMINI_API_KEY_FALLBACK_2`), automatically failing over across keys while
strictly grounding every response in live MediSync AI database intelligence.
"""

from __future__ import annotations

import re
from typing import Any

from app.config import get_settings
from app.db.connection import get_db
from app.services.expiry_rescue import analyze_expiry_rescue
from app.services.impact import calculate_impact_metrics
from app.services.procurement import get_procurement_recommendations
from app.services.redistribution import get_policy_settings, list_proposals
from app.services.risk_engine import evaluate_network_risk


SUGGESTED_PROMPTS = [
    "Which hospitals may run out of essential antibiotics in 3 days?",
    "Show medicines with critical stockout risk.",
    "Which facilities have transferable surplus?",
    "Which batches are likely to expire before use?",
    "What should we procure this week?",
    "How much inventory could be saved through redistribution?",
    "Why is Krishna Valley CHC at risk?",
]

_PLACEHOLDER_KEYS = {"", "your_api_key", "your-api-key", "changeme", "none", "null"}

_GENERIC_FACILITY_WORDS = {
    "district", "hospital", "supply", "depot", "medical", "health", "centre",
    "center", "clinic", "rural", "block", "urban", "regional", "institute",
    "general", "community", "primary", "synthetic", "valley",
}
_REGIONS = ("North", "South", "East", "West", "Central")


def _clean_facility_name(name: str) -> str:
    return name.replace(" (Synthetic)", "")


def _is_usable_key(raw: str | None) -> bool:
    if not raw:
        return False
    val = raw.strip()
    return bool(val) and val.lower() not in _PLACEHOLDER_KEYS


def _resolve_key_chain() -> tuple[list[str], str]:
    """Return ordered deduplicated server-side API keys [primary, fallback1, fallback2] and model."""
    settings = get_settings()
    chain: list[str] = []
    seen: set[str] = set()

    for raw in (
        settings.gemini_api_key,
        settings.gemini_api_key_fallback_1,
        settings.gemini_api_key_fallback_2,
    ):
        candidate = str(raw or "").strip()
        if _is_usable_key(candidate) and candidate not in seen:
            seen.add(candidate)
            chain.append(candidate)

    model = settings.gemini_model.strip() or "gemini-3.5-flash-lite"
    return chain, model


def _extract_horizon(question: str, default_horizon: int) -> int:
    q = question.lower()
    if "24 hour" in q or "24h" in q or "1 day" in q or "tomorrow" in q:
        return 1
    m = re.search(r"(\d+)\s*day", q)
    if m:
        return max(1, min(14, int(m.group(1))))
    return default_horizon


def _contains_token(ql: str, token: str) -> bool:
    t = token.strip().lower()
    if not t:
        return False
    if len(t) <= 4 or " " not in t:
        return bool(re.search(rf"\b{re.escape(t)}\b", ql))
    return t in ql


def _match_facility(ql: str, facilities: list[dict[str, Any]]) -> dict[str, Any] | None:
    for f in facilities:
        clean = _clean_facility_name(f["name"]).split(" - ")[0].strip().lower()
        if clean and clean in ql:
            return f
        if _contains_token(ql, f["city"]) or _contains_token(ql, f["id"]):
            return f
    for f in facilities:
        clean = _clean_facility_name(f["name"]).split(" - ")[0].strip().lower()
        words = [w for w in re.split(r"[^a-z0-9]+", clean) if len(w) >= 4 and w not in _GENERIC_FACILITY_WORDS]
        if any(_contains_token(ql, w) for w in words):
            return f
    return None


def _match_medicine(ql: str, medicines: list[dict[str, Any]]) -> dict[str, Any] | None:
    for m in medicines:
        if m["generic_name"].lower() in ql or _contains_token(ql, m["id"]):
            return m
    for m in medicines:
        first_word = m["generic_name"].lower().split()[0]
        if _contains_token(ql, first_word):
            return m
    return None


def _match_category(ql: str, medicines: list[dict[str, Any]]) -> str | None:
    for cat in sorted({m["category"] for m in medicines}):
        stem = cat.lower().rstrip("s")
        if stem and stem in ql:
            return cat
    return None


def _match_region(ql: str) -> str | None:
    for reg in _REGIONS:
        if _contains_token(ql, reg):
            return reg
    return None


def _build_grounding_snapshot(
    *,
    horizon: int,
    risks: list[dict[str, Any]],
    facilities: list[dict[str, Any]],
    medicines: list[dict[str, Any]],
    matched_fac: dict[str, Any] | None,
    matched_med: dict[str, Any] | None,
    matched_cat: str | None,
    matched_region: str | None,
    deterministic_summary: str,
) -> str:
    """Build a compact, factual live snapshot of MediSync AI for Gemini grounding."""
    policy = get_policy_settings()
    exp = analyze_expiry_rescue(within_days=45)
    proc = get_procurement_recommendations()
    imp = calculate_impact_metrics()
    proposals = list_proposals(limit=12)

    crit_count = sum(1 for r in risks if r["severity"] == "critical")
    high_count = sum(1 for r in risks if r["severity"] == "high")
    mod_count = sum(1 for r in risks if r["severity"] == "moderate")

    db = get_db()
    with db.read_only() as conn:
        active_alerts = [
            dict(r)
            for r in conn.execute(
                "SELECT severity, category, title, message, status FROM alerts WHERE status != 'resolved' ORDER BY created_at DESC LIMIT 6"
            ).fetchall()
        ]

    lines: list[str] = [
        f"NETWORK SUMMARY ({horizon}-day horizon):",
        f"- Facilities monitored: {len(facilities)} across North, South, East, West, Central India.",
        f"- Medicines tracked: {len(medicines)} essential medicines.",
        f"- Stockout risk positions: {crit_count} Critical, {high_count} High, {mod_count} Moderate.",
        f"- Emergency Auto-Approval policy: {'ON' if policy.get('emergency_auto_approval') else 'OFF'}.",
        f"- Active transfer proposals: {len([p for p in proposals if p['status'] != 'completed'])} pending/approved; completed transfers: {imp['completed_impact']['simulated_transfers_completed']}.",
        f"- Expiry rescue (45d): {exp['total_batches_flagged']} batches flagged, {exp['potential_rescuable_units']} units rescuable (est. ₹{exp['potential_value_saved_inr']:,.2f}).",
    ]

    if matched_fac:
        fac_risks = [r for r in risks if r["facility_id"] == matched_fac["id"]]
        fac_risks.sort(key=lambda x: x["days_remaining"])
        lines.append(
            f"\nMATCHED FACILITY ({_clean_facility_name(matched_fac['name'])}, {matched_fac['city']}, {matched_fac['state']}, Region: {matched_fac['region']}):"
        )
        for r in fac_risks[:10]:
            lines.append(
                f"  - {r['medicine_name']}: {r['severity'].upper()}, {r['current_stock']} {r['unit']} usable (~{r['days_remaining']}d left), safety stock {r['safety_stock']}."
            )

    if matched_med:
        med_risks = [r for r in risks if r["medicine_id"] == matched_med["id"]]
        med_risks.sort(key=lambda x: x["days_remaining"])
        total_stock = sum(r["current_stock"] for r in med_risks)
        unit = med_risks[0]["unit"] if med_risks else "units"
        lines.append(f"\nMATCHED MEDICINE ({matched_med['generic_name']}, Total network stock: {total_stock} {unit}):")
        lines.append("  Lowest coverage facilities:")
        for r in med_risks[:5]:
            lines.append(f"    - {_clean_facility_name(r['facility_name'])} ({r['city']}): {r['current_stock']} {r['unit']}, ~{r['days_remaining']}d left ({r['severity']})")
        surplus_med = [r for r in med_risks if (r["current_stock"] - r["predicted_consumption"] - r["safety_stock"]) >= 20]
        if surplus_med:
            lines.append("  Surplus donor facilities:")
            for r in sorted(surplus_med, key=lambda x: -(x["current_stock"] - x["predicted_consumption"] - x["safety_stock"]))[:4]:
                avail = int(r["current_stock"] - r["predicted_consumption"] - r["safety_stock"])
                lines.append(f"    - {_clean_facility_name(r['facility_name'])} ({r['city']}): {avail} {r['unit']} transferable surplus")

    if matched_region:
        reg_risks = [r for r in risks if r.get("region", "").lower() == matched_region.lower()]
        reg_facs = {r["facility_id"] for r in reg_risks}
        reg_crit = sum(1 for r in reg_risks if r["severity"] == "critical")
        reg_high = sum(1 for r in reg_risks if r["severity"] == "high")
        lines.append(f"\nMATCHED REGION ({matched_region}): {len(reg_facs)} facilities, {reg_crit} critical items, {reg_high} high-risk items.")

    if matched_cat:
        lines.append(f"\nMATCHED CATEGORY: {matched_cat}")

    lines.append("\nTOP CRITICAL & HIGH RISKS:")
    for r in [x for x in risks if x["severity"] in ("critical", "high")][:10]:
        lines.append(
            f"- [{r['severity'].upper()}] {_clean_facility_name(r['facility_name'])} ({r['city']}) | {r['medicine_name']}: "
            f"{r['current_stock']} {r['unit']}, ~{r['days_remaining']}d left, lead {r['supplier_lead_time_days']}d"
        )

    lines.append("\nACTIVE / RECENT TRANSFER PROPOSALS:")
    for p in proposals[:8]:
        lines.append(
            f"- [{p['status']}] {p['medicine_name']} ({p['proposed_quantity']} {p['unit']}): "
            f"{_clean_facility_name(p['donor_facility_name'])} -> {_clean_facility_name(p['recipient_facility_name'])} ({p['distance_km']} km)"
        )

    surplus_all = [
        (r, int(r["current_stock"] - r["predicted_consumption"] - r["safety_stock"]))
        for r in risks
        if (r["current_stock"] - r["predicted_consumption"] - r["safety_stock"]) >= 20
    ]
    surplus_all.sort(key=lambda x: -x[1])
    lines.append("\nTOP TRANSFERABLE SURPLUS:")
    for r, sur in surplus_all[:6]:
        lines.append(f"- {_clean_facility_name(r['facility_name'])} ({r['city']}) | {r['medicine_name']}: {sur} {r['unit']} surplus")

    lines.append("\nTOP EXPIRY RESCUE BATCHES:")
    for b in exp["batches"][:5]:
        rec_name = _clean_facility_name(b["recommended_recipient"]["facility_name"]) if b["recommended_recipient"] else "None"
        lines.append(
            f"- {b['medicine_name']} ({b['batch_number']}) at {_clean_facility_name(b['facility_name'])}: "
            f"{b['at_risk_wastage_units']} {b['unit']} at risk, expires in {b['days_to_expiry']}d, suggested recipient: {rec_name}"
        )

    lines.append("\nTOP PROCUREMENT RECOMMENDATIONS:")
    for r in proc["recommendations"][:6]:
        lines.append(
            f"- [{r['priority'].upper()}] {_clean_facility_name(r['facility_name'])} | {r['medicine_name']}: "
            f"order {r['suggested_quantity']} {r['unit']} from {r['supplier_name']} (est. ₹{r.get('estimated_cost_inr', 0):,.2f})"
        )

    if active_alerts:
        lines.append("\nACTIVE ALERTS:")
        for al in active_alerts[:5]:
            lines.append(f"- [{al['severity'].upper()}] {al['title']}: {al['message']}")

    lines.append(f"\nDIRECT QUERY MATCH ANALYSIS:\n{deterministic_summary}")
    return "\n".join(lines)


def _query_gemini_with_fallbacks(
    *,
    question: str,
    grounding_snapshot: str,
    history: list[dict[str, str]] | None = None,
    language: str = "en",
) -> str | None:
    """Query Gemini API using Primary -> Fallback 1 -> Fallback 2 key failover."""
    key_chain, configured_model = _resolve_key_chain()
    if not key_chain:
        return None

    import httpx

    lang_instruction = (
        "6. Respond completely in natural Hindi (Devanagari script), keeping official medicine/facility names clear."
        if language == "hi"
        else "6. Respond completely in natural Telugu script, keeping official medicine/facility names clear."
        if language == "te"
        else "6. Respond in clear, plain English."
    )

    system_instruction = (
        "You are MediFlow Copilot, the AI supply-chain assistant for MediSync AI (a healthcare essential-medicine "
        "supply intelligence platform using synthetic Indian hospital data).\n"
        "RULES:\n"
        "1. Answer the user's exact question directly, accurately, and concisely in plain language.\n"
        "2. Strictly rely ONLY on the Verified Live Network Snapshot provided below. Never invent medicine quantities, "
        "facility names, batch IDs, prices, or claim that a transfer or purchase order has already been executed unless listed as completed.\n"
        "3. If the user asks a greeting or general question about how you can help, reply conversationally and suggest relevant checks from the live snapshot.\n"
        "4. If the user asks something completely unrelated to MediSync AI or healthcare supply chains, politely clarify your scope and offer relevant supply checks you can perform.\n"
        "5. Use Indian Rupees (₹) for currency and clear bullet points when listing multiple facilities or medicines.\n"
        f"{lang_instruction}\n\n"
        f"=== VERIFIED LIVE NETWORK SNAPSHOT ===\n{grounding_snapshot}"
    )

    contents: list[dict[str, Any]] = []
    for msg in (history or [])[-6:]:
        role = "model" if msg.get("role") == "assistant" else "user"
        text = str(msg.get("text", "")).strip()
        if text:
            contents.append({"role": role, "parts": [{"text": text}]})
    contents.append({"role": "user", "parts": [{"text": question}]})

    payload = {
        "system_instruction": {"parts": [{"text": system_instruction}]},
        "contents": contents,
        "generationConfig": {"temperature": 0.2, "maxOutputTokens": 900},
    }

    models_to_try: list[str] = []
    for m in (configured_model, "gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-flash-latest"):
        if m and m not in models_to_try:
            models_to_try.append(m)

    for model in models_to_try:
        for api_key in key_chain:
            try:
                resp = httpx.post(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                    headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                    json=payload,
                    timeout=10.0,
                )
                if resp.status_code == 200:
                    data = resp.json()
                    candidates = data.get("candidates") or []
                    parts = (candidates[0].get("content") or {}).get("parts") or [] if candidates else []
                    text = "".join(str(p.get("text", "")) for p in parts).strip()
                    if text:
                        return text
            except Exception:
                continue

    return None


def answer_copilot_query(
    question: str,
    default_horizon: int = 7,
    history: list[dict[str, str]] | None = None,
    language: str = "en",
) -> dict[str, Any]:
    """Answer user supply-chain questions strictly grounded in live backend intelligence."""
    q = question.strip()
    ql = q.lower()
    horizon = _extract_horizon(q, default_horizon)

    risks = evaluate_network_risk(horizon_days=horizon)
    db = get_db()
    with db.read_only() as conn:
        facilities = [dict(r) for r in conn.execute("SELECT id, name, facility_type, city, state, region, daily_patient_load, has_cold_chain FROM facilities").fetchall()]
        medicines = [dict(r) for r in conn.execute("SELECT id, generic_name, category, unit FROM medicines").fetchall()]
        active_alerts = [dict(r) for r in conn.execute("SELECT id, severity, category, title, message, status FROM alerts WHERE status != 'resolved' ORDER BY created_at DESC LIMIT 8").fetchall()]

    matched_fac = _match_facility(ql, facilities)
    matched_med = _match_medicine(ql, medicines)
    matched_cat = _match_category(ql, medicines)
    matched_region = _match_region(ql)

    citations: list[dict[str, Any]] = []
    intent = "stockout_risks"

    has_greeting = any(_contains_token(ql, g) for g in ("hi", "hello", "hey", "help", "who are you", "what can you do", "good morning", "good afternoon", "good evening"))
    asks_supply_topic = any(
        w in ql
        for w in (
            "why", "explain", "reason", "expir", "wastage", "waste", "rescue", "shelf",
            "surplus", "donor", "donate", "transferable", "excess", "who can supply",
            "procure", "reorder", "order", "purchase", "supplier", "buy",
            "save", "saving", "impact", "cost", "avoided", "redistrib",
            "shortage", "stockout", "run out", "running out", "running low", "critical",
            "crisis", "high risk", "low stock", "transfer", "proposal", "pending",
            "alert", "facility", "facilities", "hospital", "hospitals", "clinic",
            "chc", "phc", "depot", "region", "stock", "inventory", "how much",
            "available", "balance", "medicine", "medicines", "drug", "overview",
            "health", "summary", "status", "safety stock", "reorder point", "rop",
            "fefo", "forecast", "auto approval", "auto-approval", "formula",
        )
    ) or bool(matched_fac or matched_med or matched_cat or matched_region)

    if has_greeting and not asks_supply_topic:
        intent = "greeting_or_help"
        proposals = list_proposals(limit=20)
        pending_props = [p for p in proposals if p["status"] != "completed"]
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

    elif any(w in ql for w in ("why", "explain", "reason", "cause")) and (matched_fac or matched_med):
        intent = "risk_explanation"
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
                f"• {_clean_facility_name(r['facility_name'])} — {r['medicine_name']}: {r['severity'].upper()} risk "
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

    elif any(w in ql for w in ("expir", "wastage", "waste", "rescue", "shelf", "spoil")):
        intent = "expiry_rescue"
        exp = analyze_expiry_rescue(within_days=45)
        top_batches = exp["batches"][:5]
        lines = [
            f"• {b['medicine_name']} batch {b['batch_number']} at {_clean_facility_name(b['facility_name'])}: "
            f"{b['at_risk_wastage_units']} {b['unit']} at wastage risk (expires in {b['days_to_expiry']} days). "
            + (
                f"Transferring {b['potential_rescue_units']} {b['unit']} to {_clean_facility_name(b['recommended_recipient']['facility_name'])} could save ₹{b['potential_value_saved_inr']:,.2f}."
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

    elif any(w in ql for w in ("surplus", "donor", "donate", "transferable", "excess", "who can supply", "extra stock")):
        intent = "transferable_surplus"
        surplus_list = [
            {
                "facility_id": r["facility_id"],
                "facility_name": _clean_facility_name(r["facility_name"]),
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
            and (not matched_med or r["medicine_id"] == matched_med["id"])
            and (not matched_cat or r["category"].lower() == matched_cat.lower())
            and (not matched_region or r.get("region", "").lower() == matched_region.lower())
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

    elif any(w in ql for w in ("procure", "reorder", "order", "purchase", "supplier", "buy")):
        intent = "procurement"
        proc = get_procurement_recommendations()
        recs = [
            r for r in proc["recommendations"]
            if (not matched_fac or r["facility_id"] == matched_fac["id"])
            and (not matched_med or r["medicine_id"] == matched_med["id"])
        ][:6]
        lines = [
            f"• [{r['priority'].upper()}] {_clean_facility_name(r['facility_name'])} — {r['medicine_name']}: "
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

    elif any(w in ql for w in ("save", "saving", "impact", "cost", "avoided", "inr", "rupee", "₹")) or (
        "redistrib" in ql and not any(w in ql for w in ("pending", "proposal", "queue", "list", "status"))
    ):
        intent = "impact_and_redistribution"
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

    elif any(w in ql for w in ("transfer", "proposal", "pending", "shipment", "dispatch", "redistrib")):
        intent = "transfers_queue"
        proposals = list_proposals(limit=20)
        filtered_props = [
            p for p in proposals
            if (not matched_fac or p["donor_facility_id"] == matched_fac["id"] or p["recipient_facility_id"] == matched_fac["id"])
            and (not matched_med or p["medicine_id"] == matched_med["id"])
        ]
        active = [p for p in filtered_props if p["status"] != "completed"]
        top = (active or filtered_props)[:6]
        lines = [
            f"• [{p['status'].replace('_', ' ').upper()}] {p['medicine_name']} ({p['proposed_quantity']} {p['unit']}): "
            f"{_clean_facility_name(p['donor_facility_name'])} → {_clean_facility_name(p['recipient_facility_name'])} ({p['distance_km']} km)."
            for p in top
        ]
        for p in top:
            citations.append({"type": "transfer_proposal", "proposal_id": p["id"], "status": p["status"]})
        answer = (
            f"Transfer Queue ({len(active)} active, {len(filtered_props) - len(active)} completed):\n"
            + ("\n".join(lines) if lines else "No transfer proposals match that filter.")
        )

    elif any(w in ql for w in ("alert", "notification", "alarm", "flagged")):
        intent = "alerts"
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

    elif any(w in ql for w in ("safety stock", "reorder point", "rop", "fefo", "forecast", "auto approval", "auto-approval", "formula", "how does")):
        intent = "methodology"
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

    elif any(w in ql for w in ("shortage", "stockout", "run out", "running out", "running low", "critical", "urgent", "crisis", "high risk", "low stock", "deficit")):
        intent = "stockout_risks"
        filtered = [
            r for r in risks
            if r["severity"] in ("critical", "high")
            and (not matched_cat or r["category"].lower() == matched_cat.lower())
            and (not matched_med or r["medicine_id"] == matched_med["id"])
            and (not matched_fac or r["facility_id"] == matched_fac["id"])
            and (not matched_region or r.get("region", "").lower() == matched_region.lower())
        ]
        if "3 day" in ql or "three day" in ql or horizon <= 3:
            filtered = [r for r in filtered if r["days_remaining"] <= 3.5 or r["severity"] == "critical"]
        top = filtered[:6]
        lines = [
            f"• [{r['severity'].upper()}] {_clean_facility_name(r['facility_name'])} ({r['city']}) — {r['medicine_name']}: "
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

    elif matched_fac or matched_region or any(w in ql for w in ("facility", "facilities", "hospital", "hospitals", "clinic", "chc", "phc", "depot", "region")):
        intent = "facility_status"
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
                f"{_clean_facility_name(matched_fac['name'])} ({matched_fac['facility_type']}, {matched_fac['city']}, {matched_fac['state']}, {matched_fac['region']} Zone) — "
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
                    fac_status_lines.append((c, h, f"• {_clean_facility_name(f['name'])} ({f['city']}, {f['region']}): {c} critical, {h} high risk."))
                    citations.append({"type": "facility", "facility_id": f["id"], "critical": c, "high": h})
            fac_status_lines.sort(key=lambda x: (-x[0], -x[1]))
            region_label = f"{matched_region} region" if matched_region else "network"
            answer = (
                f"Facility Status ({len(scoped_facs)} facilities in {region_label}; {len(fac_status_lines)} needing attention):\n"
                + ("\n".join(x[2] for x in fac_status_lines[:6]) if fac_status_lines else "All facilities in this scope are currently healthy.")
            )

    elif matched_med or matched_cat or any(w in ql for w in ("stock", "inventory", "how much", "available", "balance", "medicine", "medicines", "drug", "catalog")):
        intent = "medicine_stock"
        med_risks = [
            r for r in risks
            if (not matched_med or r["medicine_id"] == matched_med["id"])
            and (not matched_cat or r["category"].lower() == matched_cat.lower())
            and (not matched_region or r.get("region", "").lower() == matched_region.lower())
        ]
        if matched_med or matched_cat:
            med_risks.sort(key=lambda x: x["days_remaining"])
            total_qty = sum(r["current_stock"] for r in med_risks)
            unit = med_risks[0]["unit"] if med_risks else "units"
            low_items = med_risks[:4]
            lines = [
                f"• [{r['severity'].upper()}] {_clean_facility_name(r['facility_name'])} ({r['city']}): {r['current_stock']} {r['unit']} (~{r['days_remaining']}d remaining)"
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
                    f"• {r['medicine_name']} at {_clean_facility_name(r['facility_name'])}: {r['current_stock']} {r['unit']} (~{r['days_remaining']}d left)"
                    for r in crit_items
                )
            )

    elif any(w in ql for w in ("overview", "health", "summary", "status", "dashboard", "report", "network")):
        intent = "network_overview"
        proposals = list_proposals(limit=30)
        pending_props = [p for p in proposals if p["status"] != "completed"]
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

    else:
        intent = "general_clarification"
        crit_count = sum(1 for r in risks if r["severity"] == "critical")
        proposals = list_proposals(limit=20)
        pending_props = [p for p in proposals if p["status"] != "completed"]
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

    snapshot = _build_grounding_snapshot(
        horizon=horizon,
        risks=risks,
        facilities=facilities,
        medicines=medicines,
        matched_fac=matched_fac,
        matched_med=matched_med,
        matched_cat=matched_cat,
        matched_region=matched_region,
        deterministic_summary=answer,
    )
    llm_text = _query_gemini_with_fallbacks(
        question=q,
        grounding_snapshot=snapshot,
        history=history,
        language=language,
    )

    return {
        "question": q,
        "intent": intent,
        "horizon_days": horizon,
        "answer": llm_text or answer,
        "mode": "gemini_grounded" if llm_text else "deterministic_grounded",
        "citations": citations,
        "suggested_prompts": SUGGESTED_PROMPTS,
        "disclaimer": "Grounded in live synthetic MediSync AI data. Copilot prepares explanations and never executes actions autonomously.",
    }
