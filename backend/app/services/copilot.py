"""MediFlow Copilot: Grounded natural-language supply-chain intelligence assistant.

Supports a private server-side Primary Gemini API key + 2 Fallback API keys
configured via environment variables (`GEMINI_API_KEY`, `GEMINI_API_KEY_FALLBACK_1`,
`GEMINI_API_KEY_FALLBACK_2`), automatically failing over across keys while
strictly grounding every response in live MediSync AI database intelligence.
"""

from __future__ import annotations

from typing import Any

from app.services import copilot_answers as replies
from app.services.copilot_query import (
    clean_facility_name, contains_token, extract_horizon, match_category,
    match_facility, match_medicine, match_region, resolve_question,
)
from app.services.gemini import candidate_texts, resolve_key_chain
from app.db.connection import get_db
from app.services.expiry_rescue import analyze_expiry_rescue
from app.services.impact import calculate_impact_metrics
from app.services.procurement import get_procurement_recommendations
from app.services.redistribution import ACTIVE_TRANSFER_STATUSES, get_policy_settings, list_proposals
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
        f"- Active transfer proposals: {len([p for p in proposals if p['status'] in ACTIVE_TRANSFER_STATUSES])} pending/approved; completed transfers: {imp['completed_impact']['simulated_transfers_completed']}.",
        f"- Expiry rescue (45d): {exp['total_batches_flagged']} batches flagged, {exp['potential_rescuable_units']} units rescuable (est. ₹{exp['potential_value_saved_inr']:,.2f}).",
    ]

    if matched_fac:
        fac_risks = [r for r in risks if r["facility_id"] == matched_fac["id"]]
        fac_risks.sort(key=lambda x: x["days_remaining"])
        lines.append(
            f"\nMATCHED FACILITY ({clean_facility_name(matched_fac['name'])}, {matched_fac['city']}, {matched_fac['state']}, Region: {matched_fac['region']}):"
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
            lines.append(f"    - {clean_facility_name(r['facility_name'])} ({r['city']}): {r['current_stock']} {r['unit']}, ~{r['days_remaining']}d left ({r['severity']})")
        surplus_med = [r for r in med_risks if (r["current_stock"] - r["predicted_consumption"] - r["safety_stock"]) >= 20]
        if surplus_med:
            lines.append("  Surplus donor facilities:")
            for r in sorted(surplus_med, key=lambda x: -(x["current_stock"] - x["predicted_consumption"] - x["safety_stock"]))[:4]:
                avail = int(r["current_stock"] - r["predicted_consumption"] - r["safety_stock"])
                lines.append(f"    - {clean_facility_name(r['facility_name'])} ({r['city']}): {avail} {r['unit']} transferable surplus")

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
            f"- [{r['severity'].upper()}] {clean_facility_name(r['facility_name'])} ({r['city']}) | {r['medicine_name']}: "
            f"{r['current_stock']} {r['unit']}, ~{r['days_remaining']}d left, lead {r['supplier_lead_time_days']}d"
        )

    lines.append("\nACTIVE / RECENT TRANSFER PROPOSALS:")
    for p in proposals[:8]:
        lines.append(
            f"- [{p['status']}] {p['medicine_name']} ({p['proposed_quantity']} {p['unit']}): "
            f"{clean_facility_name(p['donor_facility_name'])} -> {clean_facility_name(p['recipient_facility_name'])} ({p['distance_km']} km)"
        )

    surplus_all = [
        (r, int(r["current_stock"] - r["predicted_consumption"] - r["safety_stock"]))
        for r in risks
        if (r["current_stock"] - r["predicted_consumption"] - r["safety_stock"]) >= 20
    ]
    surplus_all.sort(key=lambda x: -x[1])
    lines.append("\nTOP TRANSFERABLE SURPLUS:")
    for r, sur in surplus_all[:6]:
        lines.append(f"- {clean_facility_name(r['facility_name'])} ({r['city']}) | {r['medicine_name']}: {sur} {r['unit']} surplus")

    lines.append("\nTOP EXPIRY RESCUE BATCHES:")
    for b in exp["batches"][:5]:
        rec_name = clean_facility_name(b["recommended_recipient"]["facility_name"]) if b["recommended_recipient"] else "None"
        lines.append(
            f"- {b['medicine_name']} ({b['batch_number']}) at {clean_facility_name(b['facility_name'])}: "
            f"{b['at_risk_wastage_units']} {b['unit']} at risk, expires in {b['days_to_expiry']}d, suggested recipient: {rec_name}"
        )

    lines.append("\nTOP PROCUREMENT RECOMMENDATIONS:")
    for r in proc["recommendations"][:6]:
        lines.append(
            f"- [{r['priority'].upper()}] {clean_facility_name(r['facility_name'])} | {r['medicine_name']}: "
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
    keys: list[str],
    model: str,
    history: list[dict[str, str]] | None = None,
    language: str = "en",
) -> str | None:
    """Query Gemini API using Primary -> Fallback 1 -> Fallback 2 key failover."""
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

    return next(candidate_texts(payload, keys, model), None)


def _build_deterministic_answer(
    *,
    question: str,
    horizon: int,
    risks: replies.Rows,
    facilities: replies.Rows,
    medicines: replies.Rows,
    active_alerts: replies.Rows,
    facility: dict[str, Any] | None,
    medicine: dict[str, Any] | None,
    category: str | None,
    region: str | None,
) -> tuple[str, replies.Answer]:
    """Route to the first matching intent in priority order."""
    def mentions(*terms: str) -> bool:
        return any(term in question for term in terms)

    greetings = (
        "hi", "hello", "hey", "help", "who are you", "what can you do",
        "good morning", "good afternoon", "good evening",
    )
    has_greeting = any(contains_token(question, greeting) for greeting in greetings)

    if mentions("why", "explain", "reason", "cause") and (facility or medicine):
        return "risk_explanation", replies.risk_explanation(risks, facility, medicine, horizon)

    if mentions("expir", "wastage", "waste", "rescue", "shelf", "spoil"):
        return "expiry_rescue", replies.expiry_rescue()

    if mentions("surplus", "donor", "donate", "transferable", "excess", "who can supply", "extra stock"):
        return "transferable_surplus", replies.transferable_surplus(risks, facility, medicine, category, region, horizon)

    if mentions("procure", "reorder", "order", "purchase", "supplier", "buy"):
        return "procurement", replies.procurement(facility, medicine)

    if mentions("save", "saving", "impact", "cost", "avoided", "inr", "rupee", "₹") or (
        "redistrib" in question and not mentions("pending", "proposal", "queue", "list", "status")
    ):
        return "impact_and_redistribution", replies.impact_and_redistribution()

    if mentions("transfer", "proposal", "pending", "shipment", "dispatch", "redistrib"):
        return "transfers_queue", replies.transfers_queue(facility, medicine)

    if mentions("alert", "notification", "alarm", "flagged"):
        return "alerts", replies.alerts(active_alerts)

    if mentions(
        "safety stock", "reorder point", "rop", "fefo", "forecast",
        "auto approval", "auto-approval", "formula", "how does",
    ):
        return "methodology", replies.methodology()

    if mentions(
        "shortage", "stockout", "run out", "running out", "running low", "critical",
        "urgent", "crisis", "high risk", "low stock", "deficit",
    ):
        return "stockout_risks", replies.stockout_risks(risks, facility, medicine, category, region, horizon, question)

    if medicine or category or (
        not (facility or region)
        and mentions("stock", "inventory", "how much", "available", "balance", "medicine", "medicines", "drug", "catalog")
    ):
        return "medicine_stock", replies.medicine_stock(risks, medicines, facility, medicine, category, region)

    if facility or region or mentions("facility", "facilities", "hospital", "hospitals", "clinic", "chc", "phc", "depot", "region"):
        return "facility_status", replies.facility_status(risks, facilities, facility, region, horizon)

    if mentions("overview", "health", "summary", "status", "dashboard", "report", "network"):
        return "network_overview", replies.network_overview(risks, facilities, medicines, horizon)

    if has_greeting:
        return "greeting_or_help", replies.greeting_or_help(risks, facilities, medicines, horizon)

    return "general_clarification", replies.general_clarification(risks, facilities)


def answer_copilot_query(
    question: str,
    default_horizon: int = 7,
    history: list[dict[str, str]] | None = None,
    language: str = "en",
) -> dict[str, Any]:
    """Answer user supply-chain questions strictly grounded in live backend intelligence."""
    question = question.strip()
    topic = resolve_question(question, history).lower()
    horizon = extract_horizon(question, default_horizon)

    risks = evaluate_network_risk(horizon_days=horizon)
    db = get_db()
    with db.read_only() as conn:
        facilities = [dict(r) for r in conn.execute("SELECT id, name, facility_type, city, state, region, daily_patient_load, has_cold_chain FROM facilities").fetchall()]
        medicines = [dict(r) for r in conn.execute("SELECT id, generic_name, category, unit FROM medicines").fetchall()]
        active_alerts = [dict(r) for r in conn.execute("SELECT id, severity, category, title, message, status FROM alerts WHERE status != 'resolved' ORDER BY created_at DESC LIMIT 8").fetchall()]

    matched_fac = match_facility(topic, facilities)
    matched_med = match_medicine(topic, medicines)
    matched_cat = match_category(topic, medicines)
    matched_region = match_region(topic)

    intent, (answer, citations) = _build_deterministic_answer(
        question=topic,
        horizon=horizon,
        risks=risks,
        facilities=facilities,
        medicines=medicines,
        active_alerts=active_alerts,
        facility=matched_fac,
        medicine=matched_med,
        category=matched_cat,
        region=matched_region,
    )

    keys, model = resolve_key_chain()
    llm_text = None
    if keys:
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
            keys=keys,
            model=model,
            question=question,
            grounding_snapshot=snapshot,
            history=history,
            language=language,
        )

    return {
        "question": question,
        "intent": intent,
        "horizon_days": horizon,
        "answer": llm_text or answer,
        "mode": "gemini_grounded" if llm_text else "deterministic_grounded",
        "citations": citations,
        "suggested_prompts": SUGGESTED_PROMPTS,
        "disclaimer": "Grounded in live synthetic MediSync AI data. Copilot prepares explanations and never executes actions autonomously.",
    }
