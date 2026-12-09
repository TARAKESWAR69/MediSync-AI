"""Dashboard AI Intelligence: immediate attention detection, shortage split, low inventory, and redistribution guidance."""

from __future__ import annotations

import json
from typing import Any

from app.auth.rbac import AuthenticatedUser
from app.db.connection import get_db
from app.services.copilot import _clean_facility_name, _resolve_key_chain
from app.services.redistribution import generate_redistribution_proposals


_AI_BRIEF_CACHE: dict[tuple[str, int, str, int, str], dict[str, Any]] = {}


def _short_facility(name: str) -> str:
    return _clean_facility_name(name).split(" - ")[0].strip()


def _serialize_risk_item(r: dict[str, Any]) -> dict[str, Any]:
    return {
        "facility_id": r["facility_id"],
        "facility_name": r["facility_name"],
        "short_facility_name": _short_facility(r["facility_name"]),
        "city": r["city"],
        "region": r["region"],
        "medicine_id": r["medicine_id"],
        "medicine_name": r["medicine_name"],
        "unit": r["unit"],
        "current_stock": r["current_stock"],
        "safety_stock": r["safety_stock"],
        "reorder_point": r["reorder_point"],
        "avg_daily_demand": round(r["avg_daily_demand"], 1),
        "predicted_consumption": round(r["predicted_consumption"], 1),
        "projected_remaining_stock": r["projected_remaining_stock"],
        "days_remaining": r["days_remaining"],
        "predicted_shortage_date": r["predicted_shortage_date"],
        "supplier_lead_time_days": r["supplier_lead_time_days"],
        "supply_status": r["supply_status"],
        "severity": r["severity"],
        "deficit_to_safety": max(0, int(r["safety_stock"] - r["current_stock"])),
        "recommended_action": r["recommended_action"],
        "plain_explanation": r["plain_explanation"],
    }


def build_dashboard_intelligence(
    *,
    horizon_days: int,
    user: AuthenticatedUser,
    scoped_risks: list[dict[str, Any]],
    all_risks: list[dict[str, Any]],
    proposals: list[dict[str, Any]],
    expiry: dict[str, Any],
    procurement: dict[str, Any],
) -> dict[str, Any]:
    """Assemble clear structured intelligence answering immediate attention, shortages, low stock, and redistribution."""
    risk_by_pair = {(r["facility_id"], r["medicine_id"]): r for r in all_risks}

    immediate_shortages = [
        _serialize_risk_item(r)
        for r in scoped_risks
        if r["severity"] == "critical" or (r["avg_daily_demand"] > 0 and r["days_remaining"] <= 2.5)
    ]
    immediate_keys = {(item["facility_id"], item["medicine_id"]) for item in immediate_shortages}

    upcoming_shortages = [
        _serialize_risk_item(r)
        for r in scoped_risks
        if (r["facility_id"], r["medicine_id"]) not in immediate_keys
        and (
            r["severity"] in ("high", "moderate")
            or (r["avg_daily_demand"] > 0 and r["days_remaining"] <= horizon_days)
        )
    ]

    low_inventory_all = [
        _serialize_risk_item(r)
        for r in scoped_risks
        if r["severity"] in ("critical", "high", "moderate") or r["current_stock"] < r["reorder_point"]
    ]
    low_inventory_all.sort(key=lambda x: (x["days_remaining"], -x["deficit_to_safety"]))

    low_counts = {
        "critical": sum(1 for r in scoped_risks if r["severity"] == "critical"),
        "low": sum(1 for r in scoped_risks if r["severity"] == "high"),
        "watch": sum(1 for r in scoped_risks if r["severity"] == "moderate"),
        "healthy": sum(1 for r in scoped_risks if r["severity"] == "low"),
        "total_monitored": len(scoped_risks),
    }

    active_statuses = {"pending", "approved", "auto_approved", "in_transit"}
    scoped_proposals = [
        p
        for p in proposals
        if p["status"] in active_statuses
        and (
            user.role != "hospital_admin"
            or not user.facility_id
            or p["donor_facility_id"] == user.facility_id
            or p["recipient_facility_id"] == user.facility_id
        )
    ]

    covered_pairs: set[tuple[str, str]] = set()
    redistribution_plan: list[dict[str, Any]] = []

    for p in scoped_proposals:
        rec_risk = risk_by_pair.get((p["recipient_facility_id"], p["medicine_id"]))
        rec_sev = p.get("recipient_severity") or (rec_risk["severity"] if rec_risk else "high")
        rec_days = rec_risk["days_remaining"] if rec_risk else None
        donor_safe = (p["donor_available_before"] - p["proposed_quantity"]) >= p["donor_safety_stock"]
        covered_pairs.add((p["recipient_facility_id"], p["medicine_id"]))
        redistribution_plan.append({
            "id": p["id"],
            "is_persisted": True,
            "status": p["status"],
            "medicine_id": p["medicine_id"],
            "medicine_name": p["medicine_name"],
            "unit": p["unit"],
            "quantity": p["proposed_quantity"],
            "from_facility_id": p["donor_facility_id"],
            "from_facility_name": p["donor_facility_name"],
            "from_short_name": _short_facility(p["donor_facility_name"]),
            "donor_available_before": p["donor_available_before"],
            "donor_safety_stock": p["donor_safety_stock"],
            "donor_keeps_safe_reserve": donor_safe,
            "to_facility_id": p["recipient_facility_id"],
            "to_facility_name": p["recipient_facility_name"],
            "to_short_name": _short_facility(p["recipient_facility_name"]),
            "recipient_severity": rec_sev,
            "recipient_days_remaining": rec_days,
            "distance_km": p["distance_km"],
            "estimated_transport_hours": p["estimated_transport_hours"],
            "estimated_transport_cost_inr": p["estimated_transport_cost_inr"],
            "batch_number": p["batch_number"],
            "days_to_expiry": p.get("days_to_expiry"),
            "safety_assessment": p.get("safety_assessment"),
            "explanation": (
                f"Move {p['proposed_quantity']} {p['unit']} of {p['medicine_name']} from "
                f"{_short_facility(p['donor_facility_name'])} to {_short_facility(p['recipient_facility_name'])} "
                f"({p['distance_km']} km, ~{p['estimated_transport_hours']} hrs). "
                + (
                    f"Sender keeps min. reserve ({p['donor_safety_stock']} {p['unit']})."
                    if donor_safe
                    else f"Drops sender below min. reserve ({p['donor_safety_stock']} {p['unit']})."
                )
            ),
        })

    # Add live optimizer recommendations for uncovered shortages so dashboard always shows how to redistribute
    preview_matches = generate_redistribution_proposals(
        horizon_days=horizon_days,
        user=user,
        facility_id=user.facility_id if user.role == "hospital_admin" else None,
        persist=False,
    )
    for idx, pm in enumerate(preview_matches):
        pair = (pm["recipient_facility_id"], pm["medicine_id"])
        if pair in covered_pairs:
            continue
        covered_pairs.add(pair)
        rec_risk = risk_by_pair.get(pair)
        rec_days = rec_risk["days_remaining"] if rec_risk else None
        donor_safe = (pm["donor_available_before"] - pm["proposed_quantity"]) >= pm["donor_safety_stock"]
        redistribution_plan.append({
            "id": f"preview-{idx + 1}-{pm['medicine_id']}",
            "is_persisted": False,
            "status": "recommended",
            "medicine_id": pm["medicine_id"],
            "medicine_name": pm["medicine_name"],
            "unit": pm["unit"],
            "quantity": pm["proposed_quantity"],
            "from_facility_id": pm["donor_facility_id"],
            "from_facility_name": pm["donor_facility_name"],
            "from_short_name": _short_facility(pm["donor_facility_name"]),
            "donor_available_before": pm["donor_available_before"],
            "donor_safety_stock": pm["donor_safety_stock"],
            "donor_keeps_safe_reserve": donor_safe,
            "to_facility_id": pm["recipient_facility_id"],
            "to_facility_name": pm["recipient_facility_name"],
            "to_short_name": _short_facility(pm["recipient_facility_name"]),
            "recipient_severity": pm.get("recipient_severity", "high"),
            "recipient_days_remaining": rec_days,
            "distance_km": pm["distance_km"],
            "estimated_transport_hours": pm["estimated_transport_hours"],
            "estimated_transport_cost_inr": pm["estimated_transport_cost_inr"],
            "batch_number": pm["batch_number"],
            "days_to_expiry": pm.get("days_to_expiry"),
            "safety_assessment": pm.get("safety_assessment"),
            "explanation": (
                f"AI Match: Send {pm['proposed_quantity']} {pm['unit']} of {pm['medicine_name']} from "
                f"{_short_facility(pm['donor_facility_name'])} to {_short_facility(pm['recipient_facility_name'])} "
                f"({pm['distance_km']} km, ~{pm['estimated_transport_hours']} hrs). "
                f"Sender keeps min. reserve ({pm['donor_safety_stock']} {pm['unit']})."
            ),
        })

    sev_rank = {"critical": 0, "high": 1, "moderate": 2, "low": 3}
    status_rank = {"in_transit": 0, "auto_approved": 1, "approved": 2, "pending": 3, "recommended": 4}
    redistribution_plan.sort(
        key=lambda x: (
            sev_rank.get(str(x["recipient_severity"]), 3),
            status_rank.get(str(x["status"]), 4),
            x["recipient_days_remaining"] if x["recipient_days_remaining"] is not None else 999,
        )
    )

    imm_count = len(immediate_shortages)
    upc_count = len(upcoming_shortages)
    low_total = len(low_inventory_all)
    red_count = len(redistribution_plan)
    exp_count = int(expiry.get("within_30_days_count", 0))

    if imm_count > 0:
        urgency_level = "immediate_action"
        needs_immediate = True
        headline = (
            f"Immediate Attention Required: {imm_count} medicine shortage"
            f"{'s' if imm_count != 1 else ''} active now"
            + (f" & {upc_count} predicted within {horizon_days} days" if upc_count > 0 else "")
        )
    elif upc_count > 0 or low_total > 0:
        urgency_level = "watch_advised"
        needs_immediate = True
        headline = (
            f"Attention Needed Soon: {upc_count} upcoming shortage"
            f"{'s' if upc_count != 1 else ''} within {horizon_days} days · {low_total} low inventory item"
            f"{'s' if low_total != 1 else ''}"
        )
    else:
        urgency_level = "all_clear"
        needs_immediate = False
        headline = "All Clear: No immediate or upcoming medicine shortages detected"

    summary = _build_verdict_summary(
        horizon_days=horizon_days,
        imm_count=imm_count,
        upc_count=upc_count,
        low_total=low_total,
        red_count=red_count,
        exp_count=exp_count,
    )

    deterministic_brief = _build_deterministic_ai_brief(
        horizon_days=horizon_days,
        urgency_level=urgency_level,
        needs_immediate=needs_immediate,
        headline=headline,
        immediate_shortages=immediate_shortages,
        upcoming_shortages=upcoming_shortages,
        low_inventory_all=low_inventory_all,
        low_counts=low_counts,
        redistribution_plan=redistribution_plan,
        expiry=expiry,
        procurement=procurement,
    )

    return {
        "immediate_attention": {
            "needs_immediate_attention": needs_immediate,
            "urgency_level": urgency_level,
            "headline": headline,
            "summary": summary,
            "counts": {
                "active_shortages_now": imm_count,
                "upcoming_shortages_soon": upc_count,
                "low_inventory_count": low_total,
                "near_expiry_count": exp_count,
                "ready_redistribution_count": red_count,
            },
        },
        "shortage_outlook": {
            "horizon_days": horizon_days,
            "immediate_shortages": immediate_shortages[:12],
            "upcoming_shortages": upcoming_shortages[:12],
        },
        "low_inventory_summary": {
            "total_low_positions": low_total,
            **low_counts,
            "items": low_inventory_all[:12],
        },
        "redistribution_plan": redistribution_plan[:15],
        "ai_brief": deterministic_brief,
    }


def _build_verdict_summary(
    *,
    horizon_days: int,
    imm_count: int,
    upc_count: int,
    low_total: int,
    red_count: int,
    exp_count: int,
) -> str:
    if imm_count == 0 and upc_count == 0 and low_total == 0:
        return (
            f"All monitored essential medicines remain safely above minimum reserves over the next {horizon_days} days. "
            + (f"{exp_count} near-expiry batch(es) can still be reviewed." if exp_count > 0 else "No urgent transfers required.")
        )
    parts: list[str] = []
    if imm_count > 0:
        parts.append(f"{imm_count} facility-medicine pair(s) have <= 2.5 days of supply left right now")
    if upc_count > 0:
        parts.append(f"{upc_count} more will run short within {horizon_days} days")
    if low_total > 0:
        parts.append(f"{low_total} stock position(s) are below safety reserve or reorder level")
    if red_count > 0:
        parts.append(f"{red_count} safe facility-to-facility transfer(s) are ready to prevent stockouts")
    return "; ".join(parts) + "."


def _one_sentence(text: str) -> str:
    """Keep only the first clean sentence, ensuring concise single-sentence output."""
    cleaned = " ".join(str(text or "").strip().split())
    if not cleaned:
        return ""
    for sep in (". ", "! ", "? "):
        idx = cleaned.find(sep)
        if idx != -1:
            cleaned = cleaned[: idx + 1]
            break
    if cleaned[-1] not in ".!?":
        cleaned += "."
    return cleaned


def _build_deterministic_ai_brief(
    *,
    horizon_days: int,
    urgency_level: str,
    needs_immediate: bool,
    headline: str,
    immediate_shortages: list[dict[str, Any]],
    upcoming_shortages: list[dict[str, Any]],
    low_inventory_all: list[dict[str, Any]],
    low_counts: dict[str, int],
    redistribution_plan: list[dict[str, Any]],
    expiry: dict[str, Any],
    procurement: dict[str, Any],
) -> dict[str, Any]:
    if immediate_shortages:
        s0 = immediate_shortages[0]
        if upcoming_shortages:
            shortage_text = (
                f"{len(immediate_shortages)} medicine{'s are' if len(immediate_shortages) != 1 else ' is'} critically low "
                f"({s0['current_stock']} {s0['unit']} of {s0['medicine_name']} left at {s0['short_facility_name']}) "
                f"and {len(upcoming_shortages)} more are running low soon."
            )
        else:
            shortage_text = (
                f"{len(immediate_shortages)} medicine{'s are' if len(immediate_shortages) != 1 else ' is'} critically low, "
                f"led by {s0['current_stock']} {s0['unit']} of {s0['medicine_name']} left at {s0['short_facility_name']}."
            )
    elif upcoming_shortages:
        u0 = upcoming_shortages[0]
        shortage_text = (
            f"{len(upcoming_shortages)} medicine{'s are' if len(upcoming_shortages) != 1 else ' is'} running low soon, "
            f"starting with {u0['current_stock']} {u0['unit']} of {u0['medicine_name']} at {u0['short_facility_name']}."
        )
    else:
        shortage_text = "All essential medicines have enough stock right now."

    if low_inventory_all:
        l0 = low_inventory_all[0]
        inv_text = (
            f"{len(low_inventory_all)} stock item{'s are' if len(low_inventory_all) != 1 else ' is'} below safe reserve, "
            f"led by {l0['medicine_name']} at {l0['short_facility_name']} ({l0['current_stock']} {l0['unit']} left, need {l0['safety_stock']})."
        )
    else:
        inv_text = f"All {low_counts['total_monitored']} medicine stocks are safely above minimum levels."

    if redistribution_plan:
        m0 = redistribution_plan[0]
        redist_text = (
            f"Send {m0['quantity']} {m0['unit']} of {m0['medicine_name']} from {m0['from_short_name']} to {m0['to_short_name']} first."
        )
    else:
        proc_recs = procurement.get("recommendations", [])
        if proc_recs:
            p0 = proc_recs[0]
            redist_text = (
                f"Order {p0['suggested_quantity']} {p0['unit']} of {p0['medicine_name']} for {_short_facility(p0['facility_name'])} as no surplus transfer matches."
            )
        else:
            redist_text = "No inter-facility stock transfers are needed right now."

    next_steps: list[str] = []
    if redistribution_plan:
        first = redistribution_plan[0]
        next_steps.append(
            f"Move {first['quantity']} {first['unit']} of {first['medicine_name']} from {first['from_short_name']} to {first['to_short_name']}."
        )
    if immediate_shortages:
        s0 = immediate_shortages[0]
        next_steps.append(
            f"Restock {s0['medicine_name']} at {s0['short_facility_name']} immediately."
        )
    if not next_steps:
        next_steps.append("Continue routine monitoring across all facilities.")

    return {
        "needs_immediate_attention": needs_immediate,
        "urgency_level": urgency_level,
        "verdict_headline": headline,
        "shortages_now_and_upcoming": shortage_text,
        "inventory_status_summary": inv_text,
        "redistribution_guidance": redist_text,
        "top_actions": next_steps[:2],
        "mode": "deterministic_grounded",
    }


def _extract_json_block(raw_text: str) -> dict[str, Any] | None:
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.strip("`")
        if cleaned.startswith("json"):
            cleaned = cleaned[4:].strip()
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start == -1 or end == -1 or end <= start:
        return None
    try:
        parsed = json.loads(cleaned[start : end + 1])
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        return None


def generate_dashboard_ai_brief(
    *,
    horizon_days: int,
    user: AuthenticatedUser,
    intelligence: dict[str, Any],
    language: str = "en",
    force_refresh: bool = False,
) -> dict[str, Any]:
    """Generate a Gemini-powered (with automatic key failover & deterministic fallback) executive dashboard brief."""
    db = get_db()
    scope_key = user.facility_id if (user.role == "hospital_admin" and user.facility_id) else "network"
    cache_key = (str(db.db_path), horizon_days, scope_key, db.mutation_version, language)

    if not force_refresh and cache_key in _AI_BRIEF_CACHE:
        return _AI_BRIEF_CACHE[cache_key]

    det_brief = intelligence["ai_brief"]
    key_chain, configured_model = _resolve_key_chain()
    if not key_chain:
        return det_brief

    import httpx

    att = intelligence["immediate_attention"]
    short_now = intelligence["shortage_outlook"]["immediate_shortages"][:5]
    short_soon = intelligence["shortage_outlook"]["upcoming_shortages"][:5]
    low_inv = intelligence["low_inventory_summary"]["items"][:5]
    redist = intelligence["redistribution_plan"][:6]

    snapshot_lines = [
        f"Scope: {scope_key}",
        f"Counts: {json.dumps(att['counts'])}",
        "Immediate Shortages Now: " + json.dumps(
            [{"med": x["medicine_name"], "fac": x["short_facility_name"], "stock": f"{x['current_stock']} {x['unit']}", "min_safe": f"{x['safety_stock']} {x['unit']}"} for x in short_now]
        ),
        "Running Low Soon: " + json.dumps(
            [{"med": x["medicine_name"], "fac": x["short_facility_name"], "stock": f"{x['current_stock']} {x['unit']}", "min_safe": f"{x['safety_stock']} {x['unit']}"} for x in short_soon]
        ),
        "Low Inventory Positions: " + json.dumps(
            [{"med": x["medicine_name"], "fac": x["short_facility_name"], "stock": f"{x['current_stock']} {x['unit']}", "min_safe": f"{x['safety_stock']} {x['unit']}", "status": x["supply_status"]} for x in low_inv]
        ),
        "Redistribution Plan (From -> To): " + json.dumps(
            [{"med": r["medicine_name"], "qty": f"{r['quantity']} {r['unit']}", "from": r["from_short_name"], "to": r["to_short_name"], "status": r["status"]} for r in redist]
        ),
    ]
    snapshot = "\n".join(snapshot_lines)

    lang_rule = (
        "Write all string values in natural Hindi (Devanagari script), keeping official medicine and facility names clear."
        if language == "hi"
        else "Write all string values in natural Telugu script, keeping official medicine and facility names clear."
        if language == "te"
        else "Write all string values in clear, direct English."
    )

    system_prompt = (
        "You are MediSync AI's assistant. Use simple everyday English that anyone can understand immediately.\n"
        "Each field MUST be strictly ONE clear sentence (max 22 words). ALWAYS write the exact medicine name alongside every quantity or unit "
        "(for example: '12 sachets of ORS WHO Formula Sachet', '52 sachets of ORS WHO Formula Sachet'). NEVER omit the medicine name.\n"
        "NEVER mention calendar dates, months, or decimal days left (like '1.4 days' or '09 Dec').\n"
        f"{lang_rule}\n"
        "Cite ONLY facilities, medicines, quantities, and numbers in the snapshot.\n"
        "Respond ONLY with valid JSON containing these exact keys:\n"
        '{"verdict_headline": string, "shortages_now_and_upcoming": string, "inventory_status_summary": string, '
        '"redistribution_guidance": string, "top_actions": [string, string]}'
    )

    payload = {
        "system_instruction": {"parts": [{"text": system_prompt}]},
        "contents": [{"role": "user", "parts": [{"text": snapshot}]}],
        "generationConfig": {"temperature": 0.15, "maxOutputTokens": 650},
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
                    timeout=8.0,
                )
                if resp.status_code == 200:
                    data = resp.json()
                    candidates = data.get("candidates") or []
                    parts = (candidates[0].get("content") or {}).get("parts") or [] if candidates else []
                    raw_text = "".join(str(p.get("text", "")) for p in parts).strip()
                    parsed = _extract_json_block(raw_text)
                    if parsed and all(
                        k in parsed
                        for k in (
                            "verdict_headline",
                            "shortages_now_and_upcoming",
                            "inventory_status_summary",
                            "redistribution_guidance",
                        )
                    ):
                        med_tokens = {
                            m.split()[0].lower()
                            for x in (short_now + short_soon + low_inv + redist)
                            for m in [str(x.get("medicine_name", ""))]
                            if m
                        }
                        short_txt = _one_sentence(str(parsed["shortages_now_and_upcoming"]))
                        inv_txt = _one_sentence(str(parsed["inventory_status_summary"]))
                        redist_txt = _one_sentence(str(parsed["redistribution_guidance"]))

                        if (short_now or short_soon) and not any(tok in short_txt.lower() for tok in med_tokens):
                            short_txt = det_brief["shortages_now_and_upcoming"]
                        if low_inv and not any(tok in inv_txt.lower() for tok in med_tokens):
                            inv_txt = det_brief["inventory_status_summary"]
                        if redist and not any(tok in redist_txt.lower() for tok in med_tokens):
                            redist_txt = det_brief["redistribution_guidance"]

                        result = {
                            "needs_immediate_attention": att["needs_immediate_attention"],
                            "urgency_level": att["urgency_level"],
                            "verdict_headline": _one_sentence(str(parsed["verdict_headline"])),
                            "shortages_now_and_upcoming": short_txt,
                            "inventory_status_summary": inv_txt,
                            "redistribution_guidance": redist_txt,
                            "top_actions": [
                                _one_sentence(str(a)) for a in (parsed.get("top_actions") or det_brief["top_actions"])[:3]
                            ],
                            "mode": "gemini_grounded",
                        }
                        _AI_BRIEF_CACHE[cache_key] = result
                        return result
            except Exception:
                continue

    return det_brief
