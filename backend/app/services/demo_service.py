"""Guided Live Hackathon Demonstration Mode & Deterministic Reset Service.

Showcases the complete 14-point MediSync AI value loop end-to-end without
corrupting the reproducible synthetic baseline dataset.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any

from app.auth.rbac import AuthenticatedUser
from app.db.connection import get_db
from app.db.seed import DEMO_DONOR, DEMO_TARGET, seed_database
from app.services.audit import record_audit_event
from app.services.impact import calculate_impact_metrics
from app.services.redistribution import (
    complete_transfer,
    generate_redistribution_proposals,
    get_policy_settings,
    list_proposals,
    review_proposal,
)
from app.services.risk_engine import evaluate_network_risk


DEMO_STEPS = [
    {"step": 0, "title": "Ready", "description": "Baseline healthcare network loaded."},
    {"step": 1, "title": "Healthy Stock Baseline", "description": "All hospitals operating safely above minimum reserve."},
    {"step": 2, "title": "Sudden Demand Surge", "description": "Patient admissions spike at Krishna Valley CHC, accelerating Ceftriaxone usage."},
    {"step": 3, "title": "AI Stockout Warning", "description": "System detects stock will breach minimum reserve before standard restock arrives."},
    {"step": 4, "title": "Smart Transfer Match", "description": "AI locates surplus stock at Deccan Central Depot (Hyderabad) using earliest-expiry (FEFO) matching."},
    {"step": 5, "title": "Pharmacist Approval", "description": "Reviewing reserve safety checks and dispatching the transfer (In Transit)."},
    {"step": 6, "title": "Delivery Confirmed", "description": "Stock received, inventory audit logged, and critical alert automatically resolved."},
]


def get_demo_status(*, include_derived_metrics: bool = True) -> dict[str, Any]:
    """Return live progress and current target facility/medicine metrics for the demo."""
    db = get_db()
    with db.read_only() as conn:
        st = conn.execute("SELECT * FROM demo_state WHERE id = 1").fetchone()
    state = dict(st) if st else {
        "is_active": 0,
        "current_step": 0,
        "target_facility_id": DEMO_TARGET[0],
        "target_medicine_id": DEMO_TARGET[1],
        "donor_facility_id": DEMO_DONOR[0],
        "proposal_id": None,
    }

    if not include_derived_metrics:
        return {
            "is_active": bool(state["is_active"]),
            "current_step": int(state["current_step"]),
            "steps": DEMO_STEPS,
            "target_facility_id": state["target_facility_id"],
            "target_medicine_id": state["target_medicine_id"],
            "donor_facility_id": state["donor_facility_id"],
            "synthetic_disclaimer": "Guided Simulated Hackathon Demonstration — synthetic data & simulated workflows only.",
        }

    target_risk = evaluate_network_risk(
        horizon_days=7,
        facility_id=state["target_facility_id"],
        medicine_id=state["target_medicine_id"],
    )
    donor_risk = evaluate_network_risk(
        horizon_days=7,
        facility_id=state["donor_facility_id"],
        medicine_id=state["target_medicine_id"],
    )

    proposal = None
    if state.get("proposal_id"):
        matches = [p for p in list_proposals(limit=50) if p["id"] == state["proposal_id"]]
        proposal = matches[0] if matches else None

    policy = get_policy_settings()
    impact = calculate_impact_metrics()

    return {
        "is_active": bool(state["is_active"]),
        "current_step": int(state["current_step"]),
        "steps": DEMO_STEPS,
        "target_facility_id": state["target_facility_id"],
        "target_medicine_id": state["target_medicine_id"],
        "donor_facility_id": state["donor_facility_id"],
        "target_status": target_risk[0] if target_risk else None,
        "donor_status": donor_risk[0] if donor_risk else None,
        "proposal": proposal,
        "emergency_auto_approval": policy["emergency_auto_approval"],
        "impact": impact,
        "synthetic_disclaimer": "Guided Simulated Hackathon Demonstration — synthetic data & simulated workflows only.",
    }


def start_demo(
    user: AuthenticatedUser,
    *,
    include_derived_metrics: bool = True,
    reset_baseline: bool = True,
) -> dict[str, Any]:
    """Activate Step 1, optionally rebuilding the reproducible synthetic baseline."""
    if reset_baseline:
        seed_database(force_reset=True)
    db = get_db()
    now_iso = datetime.now(timezone.utc).isoformat()
    with db.session(immediate=True) as conn:
        conn.execute(
            "UPDATE demo_state SET is_active = 1, current_step = 1, proposal_id = NULL, updated_at = ? WHERE id = 1",
            (now_iso,),
        )
        record_audit_event(
            conn,
            user_id=user.id,
            username=user.username,
            role=user.role,
            action="DEMO_STARTED",
            entity_type="demo_scenario",
            entity_id="live-demo-v1",
            facility_id=DEMO_TARGET[0],
            medicine_id=DEMO_TARGET[1],
            new_state="step_1_baseline_healthy",
            reason=(
                "Started guided Live Hackathon Demonstration Mode from clean synthetic baseline."
                if reset_baseline
                else "Started guided Live Hackathon Demonstration Mode using the current synthetic network state."
            ),
        )
    return get_demo_status(include_derived_metrics=include_derived_metrics)


def _execute_single_step(
    *,
    db: Any,
    user: AuthenticatedUser,
    next_step: int,
    fac_id: str,
    med_id: str,
    now_iso: str,
    today: date,
) -> None:
    """Apply deterministic state transition for one forward demo stage."""
    if next_step == 2:
        # Inject 3-day acute demand spike + draw local buffer down below minimum reserve (~42 vials)
        with db.session(immediate=True) as conn:
            for d_back, spike_qty in [(3, 34.0), (2, 38.0), (1, 42.0)]:
                rec_date = (today - timedelta(days=d_back)).isoformat()
                conn.execute(
                    """
                    INSERT INTO consumption_history (facility_id, medicine_id, record_date, quantity_consumed, is_missing_imputed, notes)
                    VALUES (?, ?, ?, ?, 0, 'Acute inpatient demand surge')
                    ON CONFLICT(facility_id, medicine_id, record_date) DO UPDATE SET
                        quantity_consumed = excluded.quantity_consumed,
                        notes = excluded.notes
                    """,
                    (fac_id, med_id, rec_date, spike_qty),
                )

            batches = conn.execute(
                """
                SELECT id, quantity_available FROM medicine_batches
                WHERE facility_id = ? AND medicine_id = ? AND is_quarantined = 0
                ORDER BY expiry_date ASC
                """,
                (fac_id, med_id),
            ).fetchall()
            total_avail = sum(int(b["quantity_available"]) for b in batches)
            target_remaining = 42
            to_deduct = max(0, total_avail - target_remaining)
            rem = to_deduct
            for b in batches:
                if rem <= 0:
                    break
                cur_q = int(b["quantity_available"])
                take = min(cur_q, rem)
                conn.execute("UPDATE medicine_batches SET quantity_available = ? WHERE id = ?", (cur_q - take, b["id"]))
                rem -= take

            conn.execute(
                """
                INSERT INTO stock_movements (
                    id, facility_id, medicine_id, batch_id, movement_type,
                    quantity_delta, previous_qty, new_qty, reason, performed_by, created_at
                ) VALUES (?, ?, ?, ?, 'demo_spike', ?, ?, ?, ?, ?, ?)
                """,
                (
                    f"MOV-{uuid.uuid4().hex[:10].upper()}",
                    fac_id,
                    med_id,
                    batches[0]["id"] if batches else None,
                    -to_deduct,
                    total_avail,
                    total_avail - to_deduct,
                    "Inpatient antibiotic demand surge at Krishna Valley CHC",
                    user.username,
                    now_iso,
                ),
            )
            conn.execute("UPDATE demo_state SET current_step = 2, updated_at = ? WHERE id = 1", (now_iso,))
            record_audit_event(
                conn,
                user_id=user.id,
                username=user.username,
                role=user.role,
                action="DEMO_DEMAND_SPIKE_TRIGGERED",
                entity_type="demo_scenario",
                entity_id="live-demo-v1",
                facility_id=fac_id,
                medicine_id=med_id,
                quantity=-to_deduct,
                previous_state=str(total_avail),
                new_state=str(total_avail - to_deduct),
                reason="Inpatient demand surge for Ceftriaxone 1g Injection at Krishna Valley CHC.",
            )

    elif next_step == 3:
        with db.session(immediate=True) as conn:
            conn.execute("UPDATE demo_state SET current_step = 3, updated_at = ? WHERE id = 1", (now_iso,))
        from app.services.alerts import sync_and_list_alerts
        sync_and_list_alerts(user)

    elif next_step == 4:
        # Generate FEFO proposal specifically for target facility & medicine
        props = generate_redistribution_proposals(
            horizon_days=7,
            user=user,
            medicine_id=med_id,
            facility_id=fac_id,
            persist=True,
            is_demo_scenario=True,
        )
        prop_id = props[0]["id"] if props else None
        donor_id = props[0]["donor_facility_id"] if props else DEMO_DONOR[0]
        with db.session(immediate=True) as conn:
            conn.execute(
                "UPDATE demo_state SET current_step = 4, donor_facility_id = ?, proposal_id = ?, updated_at = ? WHERE id = 1",
                (donor_id, prop_id, now_iso),
            )

    elif next_step == 5:
        with db.read_only() as conn:
            prop_id = conn.execute("SELECT proposal_id FROM demo_state WHERE id = 1").fetchone()["proposal_id"]
        if prop_id:
            matches = [p for p in list_proposals(limit=50) if p["id"] == prop_id]
            if matches and matches[0]["status"] == "pending":
                review_proposal(
                    proposal_id=prop_id,
                    decision="approved",
                    reason="Pharmacist verified donor reserve and dispatched transfer into transit.",
                    user=user,
                )
        with db.session(immediate=True) as conn:
            conn.execute("UPDATE demo_state SET current_step = 5, updated_at = ? WHERE id = 1", (now_iso,))

    elif next_step == 6:
        with db.read_only() as conn:
            prop_id = conn.execute("SELECT proposal_id FROM demo_state WHERE id = 1").fetchone()["proposal_id"]
        if prop_id:
            matches = [p for p in list_proposals(limit=50) if p["id"] == prop_id]
            if matches:
                if matches[0]["status"] == "pending":
                    review_proposal(
                        proposal_id=prop_id,
                        decision="approved",
                        reason="Authorized before delivery confirmation.",
                        user=user,
                    )
                if matches[0]["status"] in ("pending", "approved", "auto_approved", "in_transit"):
                    complete_transfer(
                        proposal_id=prop_id,
                        reason="Confirmed delivery at Krishna Valley CHC.",
                        user=user,
                    )
        with db.session(immediate=True) as conn:
            conn.execute("UPDATE demo_state SET current_step = 6, updated_at = ? WHERE id = 1", (now_iso,))


def step_demo(user: AuthenticatedUser, auto_execute_step: int | None = None) -> dict[str, Any]:
    """Advance or rewind the guided demo scenario step-by-step deterministically."""
    db = get_db()
    now_iso = datetime.now(timezone.utc).isoformat()
    today = date.today()

    with db.read_only() as conn:
        st = dict(conn.execute("SELECT * FROM demo_state WHERE id = 1").fetchone())

    if not st["is_active"]:
        start_demo(user)
        current_step = 1
    else:
        current_step = int(st["current_step"])

    target_step = auto_execute_step if auto_execute_step is not None else min(6, current_step + 1)
    target_step = max(1, min(6, target_step))
    fac_id = st["target_facility_id"]
    med_id = st["target_medicine_id"]

    if target_step < current_step:
        if current_step == 3 and target_step == 2:
            with db.session(immediate=True) as conn:
                conn.execute("UPDATE demo_state SET current_step = 2, updated_at = ? WHERE id = 1", (now_iso,))
            return get_demo_status()
        # Deterministic rewind: restore clean Step 1 baseline and replay up to target_step
        start_demo(user)
        current_step = 1

    for next_s in range(current_step + 1, target_step + 1):
        _execute_single_step(
            db=db,
            user=user,
            next_step=next_s,
            fac_id=fac_id,
            med_id=med_id,
            now_iso=now_iso,
            today=today,
        )

    return get_demo_status()


def reset_demo(user: AuthenticatedUser) -> dict[str, Any]:
    """Deterministically restore the clean baseline database state for repeatable demos."""
    seed_database(force_reset=True)
    db = get_db()
    with db.session(immediate=True) as conn:
        record_audit_event(
            conn,
            user_id=user.id,
            username=user.username,
            role=user.role,
            action="DEMO_RESET",
            entity_type="demo_scenario",
            entity_id="live-demo-v1",
            new_state="baseline_restored",
            reason="Reset demonstration environment to clean reproducible baseline (seed=42).",
        )
    return get_demo_status()

