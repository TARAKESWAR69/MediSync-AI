"""Deterministic synthetic Indian healthcare network seeder (seed=42).

All facilities, suppliers, medicines, batches, and consumption series are
clearly synthetic and designed solely for decision-support demonstration.
"""

from __future__ import annotations

import json
import random
from datetime import date, datetime, timedelta, timezone

import numpy as np

from app.auth.security import hash_password
from app.db.connection import DatabaseManager, get_db


SEED = 42

DEMO_USERS = [
    {
        "id": "usr-admin-01",
        "username": "admin_ananya",
        "full_name": "Dr. Ananya Sharma",
        "email": "ananya.sharma@medisync.demo",
        "plain_password": "DemoAdmin!2026",
        "role": "network_admin",
        "facility_id": None,
    },
    {
        "id": "usr-hosp-01",
        "username": "hosp_vikram",
        "full_name": "Vikram Rao",
        "email": "vikram.rao@medisync.demo",
        "plain_password": "DemoHosp!2026",
        "role": "hospital_admin",
        "facility_id": "FAC-VJA-01",
    },
    {
        "id": "usr-pharm-01",
        "username": "pharm_meera",
        "full_name": "Meera Nair",
        "email": "meera.nair@medisync.demo",
        "plain_password": "DemoPharm!2026",
        "role": "pharmacist",
        "facility_id": "FAC-BLR-01",
    },
    {
        "id": "usr-scm-01",
        "username": "scm_arjun",
        "full_name": "Arjun Deshmukh",
        "email": "arjun.deshmukh@medisync.demo",
        "plain_password": "DemoSCM!2026",
        "role": "supply_chain_manager",
        "facility_id": None,
    },
]

FACILITIES = [
    ("FAC-DEL-01", "DL-TER-01", "Metro Apex Hospital - New Delhi", "Tertiary", "New Delhi", "Delhi", "North", 28.6139, 77.2090, 950, 1450, 1, 1.00, 1, 120000),
    ("FAC-DEL-DEP", "DL-DEP-01", "North Central Supply Depot - Ghaziabad", "Regional Depot", "Ghaziabad", "Uttar Pradesh", "North", 28.6692, 77.4538, 0, 0, 2, 0.80, 1, 250000),
    ("FAC-LKO-01", "UP-TER-01", "Gomti Medical Institute - Lucknow", "Tertiary", "Lucknow", "Uttar Pradesh", "North", 26.8467, 80.9462, 780, 1180, 1, 1.10, 1, 95000),
    ("FAC-JAI-01", "RJ-DIS-01", "Aravalli District Hospital - Jaipur", "District", "Jaipur", "Rajasthan", "North", 26.9124, 75.7873, 380, 620, 2, 1.20, 1, 55000),
    ("FAC-JAI-02", "RJ-PHC-01", "Chomu Rural PHC - Jaipur Rural", "PHC", "Chomu", "Rajasthan", "North", 27.1680, 75.7211, 35, 165, 1, 1.50, 0, 14000),
    ("FAC-CHD-01", "CH-DIS-01", "Shivalik Regional Hospital - Chandigarh", "District", "Chandigarh", "Chandigarh", "North", 30.7333, 76.7794, 420, 640, 2, 1.10, 1, 62000),
    ("FAC-MUM-01", "MH-TER-01", "Konkan Apex Medical Centre - Mumbai", "Tertiary", "Mumbai", "Maharashtra", "West", 19.0760, 72.8777, 1050, 1620, 1, 1.00, 1, 130000),
    ("FAC-PUN-01", "MH-CHC-01", "Sahyadri Community Health Centre - Pune Rural", "CHC", "Baramati", "Maharashtra", "West", 18.1517, 74.5768, 90, 290, 2, 1.38, 1, 24000),
    ("FAC-NAG-01", "MH-DIS-01", "Vidarbha District Hospital - Nagpur", "District", "Nagpur", "Maharashtra", "West", 21.1458, 79.0882, 410, 680, 2, 1.25, 1, 58000),
    ("FAC-AMD-01", "GJ-DIS-01", "Sabarmati Civil Hospital - Ahmedabad", "District", "Ahmedabad", "Gujarat", "West", 23.0225, 72.5714, 520, 810, 2, 1.15, 1, 70000),
    ("FAC-SRT-DEP", "GJ-DEP-01", "Western Logistics Hub - Surat", "Regional Depot", "Surat", "Gujarat", "West", 21.1702, 72.8311, 0, 0, 2, 0.80, 1, 240000),
    ("FAC-BLR-01", "KA-TER-01", "Kaveri Clinical Institute - Bengaluru", "Tertiary", "Bengaluru", "Karnataka", "South", 12.9716, 77.5946, 880, 1340, 1, 1.00, 1, 115000),
    ("FAC-BLR-02", "KA-CHC-01", "Devanahalli CHC - Bengaluru Rural", "CHC", "Devanahalli", "Karnataka", "South", 13.2466, 77.7112, 80, 245, 2, 1.40, 1, 22000),
    ("FAC-HYD-01", "TS-TER-01", "Deccan General Hospital - Hyderabad", "Tertiary", "Hyderabad", "Telangana", "South", 17.3850, 78.4867, 920, 1410, 1, 1.05, 1, 118000),
    ("FAC-HYD-DEP", "TS-DEP-01", "Deccan Central Supply Depot - Hyderabad", "Regional Depot", "Hyderabad", "Telangana", "South", 17.4483, 78.3915, 0, 0, 2, 0.80, 1, 260000),
    ("FAC-WGL-01", "TS-DIS-01", "Kakatiya District Hospital - Warangal", "District", "Warangal", "Telangana", "South", 17.9689, 79.5941, 340, 560, 2, 1.32, 1, 48000),
    ("FAC-VJA-01", "AP-CHC-01", "Krishna Valley CHC - Vijayawada", "CHC", "Vijayawada", "Andhra Pradesh", "South", 16.5062, 80.6480, 110, 320, 1, 1.42, 1, 28000),
    ("FAC-CHE-01", "TN-TER-01", "Coromandel Medical College - Chennai", "Tertiary", "Chennai", "Tamil Nadu", "South", 13.0827, 80.2707, 840, 1290, 1, 1.05, 1, 110000),
    ("FAC-MAD-01", "TN-PHC-01", "Melur Rural PHC - Madurai Rural", "PHC", "Melur", "Tamil Nadu", "South", 10.0308, 78.3389, 30, 150, 1, 1.55, 0, 12000),
    ("FAC-KOL-01", "WB-TER-01", "Hooghly Medical Centre - Kolkata", "Tertiary", "Kolkata", "West Bengal", "East", 22.5726, 88.3639, 910, 1380, 1, 1.08, 1, 112000),
    ("FAC-KOL-DEP", "WB-DEP-01", "Eastern Regional Pharmacy Depot - Howrah", "Regional Depot", "Howrah", "West Bengal", "East", 22.5958, 88.2636, 0, 0, 2, 0.80, 1, 230000),
    ("FAC-PAT-01", "BR-DIS-01", "Magadh District Hospital - Patna", "District", "Patna", "Bihar", "East", 25.5941, 85.1376, 460, 790, 1, 1.35, 1, 64000),
    ("FAC-PAT-02", "BR-PHC-01", "Barh Block PHC - Patna Rural", "PHC", "Barh", "Bihar", "East", 25.4810, 85.7082, 40, 210, 1, 1.55, 1, 15000),
    ("FAC-BHO-01", "MP-DIS-01", "Malwa District Hospital - Bhopal", "District", "Bhopal", "Madhya Pradesh", "Central", 23.2599, 77.4126, 390, 610, 2, 1.28, 1, 52000),
]

SUPPLIERS = [
    ("SUP-01", "Bharat Generics Depot", "Hyderabad", "Telangana", 3, 0.96, 150),
    ("SUP-02", "MedLife Formulations", "Ahmedabad", "Gujarat", 4, 0.93, 200),
    ("SUP-03", "Kaveri Lifesciences", "Bengaluru", "Karnataka", 3, 0.95, 120),
    ("SUP-04", "Indus Care Pharma", "Baddi", "Himachal Pradesh", 6, 0.88, 250),
    ("SUP-05", "Vindhya Medical Supplies", "Pune", "Maharashtra", 5, 0.91, 180),
    ("SUP-06", "Eastern Essential Logistics", "Kolkata", "West Bengal", 7, 0.85, 200),
]

MEDICINES = [
    ("MED-AMOX-500", "ESS-ABX-01", "Amoxicillin 500mg Capsule", "Antibiotics", "Penicillin", "capsules", "critical_essential", 0, 4.2, 1.50, "SUP-01", 45),
    ("MED-AZIT-500", "ESS-ABX-02", "Azithromycin 500mg Tablet", "Antibiotics", "Macrolide", "tablets", "critical_essential", 0, 11.5, 1.45, "SUP-02", 45),
    ("MED-CEFT-1G", "ESS-ABX-03", "Ceftriaxone 1g Injection", "Antibiotics", "Cephalosporin", "vials", "critical_essential", 0, 48.0, 1.55, "SUP-01", 30),
    ("MED-CIPR-500", "ESS-ABX-04", "Ciprofloxacin 500mg Tablet", "Antibiotics", "Fluoroquinolone", "tablets", "essential", 0, 3.8, 1.40, "SUP-04", 45),
    ("MED-DOXY-100", "ESS-ABX-05", "Doxycycline 100mg Capsule", "Antibiotics", "Tetracycline", "capsules", "essential", 0, 3.1, 1.40, "SUP-02", 45),
    ("MED-MERO-1G", "ESS-ABX-06", "Meropenem 1g Injection", "Antibiotics", "Carbapenem", "vials", "critical_essential", 0, 285.0, 1.60, "SUP-03", 30),
    ("MED-PIPT-45", "ESS-ABX-07", "Piperacillin-Tazobactam 4.5g", "Antibiotics", "Beta-Lactam", "vials", "critical_essential", 0, 165.0, 1.50, "SUP-03", 30),
    ("MED-VANC-500", "ESS-ABX-08", "Vancomycin 500mg Injection", "Antibiotics", "Glycopeptide", "vials", "critical_essential", 0, 210.0, 1.55, "SUP-05", 30),
    ("MED-PARA-500", "ESS-ANL-01", "Paracetamol 500mg Tablet", "Analgesics", "Antipyretic", "tablets", "critical_essential", 0, 1.1, 1.35, "SUP-01", 60),
    ("MED-PARA-PED", "ESS-ANL-02", "Paracetamol 150mg/ml Drops", "Maternal & Pediatric", "Antipyretic", "bottles", "essential", 0, 24.0, 1.40, "SUP-05", 45),
    ("MED-ORS-WHO", "ESS-GI-01", "ORS WHO Formula Sachet", "Gastrointestinal", "Rehydration", "sachets", "critical_essential", 0, 4.5, 1.40, "SUP-01", 60),
    ("MED-ZINC-20", "ESS-PED-01", "Zinc Sulphate 20mg Tablet", "Maternal & Pediatric", "Micronutrient", "tablets", "essential", 0, 1.8, 1.35, "SUP-04", 60),
    ("MED-IFA-TAB", "ESS-MAT-01", "Iron + Folic Acid Tablet", "Maternal & Pediatric", "Hematinic", "tablets", "essential", 0, 1.4, 1.35, "SUP-06", 60),
    ("MED-OXYT-10", "ESS-MAT-02", "Oxytocin 10IU Injection", "Maternal & Pediatric", "Uterotonic", "ampoules", "critical_essential", 1, 22.0, 1.65, "SUP-03", 21),
    ("MED-MGSO-50", "ESS-MAT-03", "Magnesium Sulphate 50% Inj", "Maternal & Pediatric", "Anticonvulsant", "ampoules", "critical_essential", 0, 18.5, 1.55, "SUP-05", 45),
    ("MED-METF-500", "ESS-END-01", "Metformin 500mg Tablet", "Endocrine", "Antidiabetic", "tablets", "essential", 0, 2.2, 1.35, "SUP-02", 60),
    ("MED-INSU-REG", "ESS-END-02", "Human Regular Insulin 40IU/ml", "Endocrine", "Insulin", "vials", "critical_essential", 1, 145.0, 1.60, "SUP-03", 21),
    ("MED-AMLO-5", "ESS-CV-01", "Amlodipine 5mg Tablet", "Cardiovascular", "Antihypertensive", "tablets", "essential", 0, 2.4, 1.35, "SUP-02", 60),
    ("MED-ATOR-20", "ESS-CV-02", "Atorvastatin 20mg Tablet", "Cardiovascular", "Statin", "tablets", "supportive", 0, 5.2, 1.30, "SUP-05", 60),
    ("MED-FURO-40", "ESS-CV-03", "Furosemide 40mg Tablet", "Cardiovascular", "Diuretic", "tablets", "essential", 0, 2.0, 1.35, "SUP-04", 60),
    ("MED-HEPA-5K", "ESS-CV-04", "Heparin Sodium 5000IU/ml", "Cardiovascular", "Anticoagulant", "vials", "critical_essential", 0, 115.0, 1.55, "SUP-03", 30),
    ("MED-ADRE-1", "ESS-ICU-01", "Adrenaline 1mg/ml Ampoule", "Emergency & ICU", "Sympathomimetic", "ampoules", "critical_essential", 0, 14.0, 1.70, "SUP-01", 30),
    ("MED-ATRO-06", "ESS-ICU-02", "Atropine Sulphate 0.6mg/ml", "Emergency & ICU", "Anticholinergic", "ampoules", "critical_essential", 0, 9.5, 1.60, "SUP-01", 30),
    ("MED-DOPA-40", "ESS-ICU-03", "Dopamine 40mg/ml Injection", "Emergency & ICU", "Vasopressor", "ampoules", "critical_essential", 0, 32.0, 1.60, "SUP-03", 30),
    ("MED-HYDR-100", "ESS-ICU-04", "Hydrocortisone 100mg Inj", "Emergency & ICU", "Corticosteroid", "vials", "critical_essential", 0, 38.0, 1.50, "SUP-05", 45),
    ("MED-DEXA-4", "ESS-ICU-05", "Dexamethasone 4mg Injection", "Emergency & ICU", "Corticosteroid", "ampoules", "essential", 0, 12.0, 1.45, "SUP-04", 45),
    ("MED-MIDA-1", "ESS-ICU-06", "Midazolam 1mg/ml Injection", "Emergency & ICU", "Sedative", "vials", "essential", 0, 44.0, 1.50, "SUP-05", 30),
    ("MED-TRAN-500", "ESS-ICU-07", "Tranexamic Acid 500mg Inj", "Emergency & ICU", "Antifibrinolytic", "ampoules", "critical_essential", 0, 56.0, 1.55, "SUP-02", 45),
    ("MED-RL-500", "ESS-IV-01", "Ringer Lactate 500ml IV", "IV Fluids", "Crystalloid", "bottles", "critical_essential", 0, 42.0, 1.50, "SUP-04", 45),
    ("MED-NS-500", "ESS-IV-02", "Normal Saline 0.9% 500ml", "IV Fluids", "Crystalloid", "bottles", "critical_essential", 0, 38.0, 1.45, "SUP-04", 45),
    ("MED-SALB-100", "ESS-RSP-01", "Salbutamol 100mcg Inhaler", "Respiratory", "Bronchodilator", "inhalers", "critical_essential", 0, 98.0, 1.45, "SUP-02", 45),
    ("MED-ARTE-LUM", "ESS-INF-01", "Artemether-Lumefantrine 20/120", "Antimalarial", "Antimalarial", "tablets", "critical_essential", 0, 18.0, 1.55, "SUP-06", 45),
    ("MED-RABI-VAC", "ESS-VAC-01", "Rabies Vaccine (Human) Vial", "Vaccines", "Immunobiological", "vials", "critical_essential", 1, 320.0, 1.65, "SUP-01", 21),
    ("MED-PANT-40", "ESS-GI-02", "Pantoprazole 40mg IV", "Gastrointestinal", "PPI", "vials", "supportive", 0, 29.0, 1.35, "SUP-02", 45),
    ("MED-ONDA-4", "ESS-GI-03", "Ondansetron 4mg Tablet", "Gastrointestinal", "Antiemetic", "tablets", "supportive", 0, 3.6, 1.35, "SUP-06", 60),
    ("MED-RIFI-FDC", "ESS-INF-02", "Rifampicin-Isoniazid FDC", "Infectious Disease", "Antitubercular", "tablets", "critical_essential", 0, 7.5, 1.50, "SUP-06", 45),
]

# Intentional realistic shortage & surplus profiles for rich out-of-the-box demos
SHORTAGE_TARGETS: dict[tuple[str, str], float] = {
    ("FAC-PAT-02", "MED-AMOX-500"): 1.6,
    ("FAC-JAI-02", "MED-ORS-WHO"): 1.3,
    ("FAC-MAD-01", "MED-AZIT-500"): 1.8,
    ("FAC-WGL-01", "MED-RL-500"): 2.1,
    ("FAC-PUN-01", "MED-OXYT-10"): 2.3,
    ("FAC-PAT-01", "MED-INSU-REG"): 1.9,
    ("FAC-BLR-02", "MED-ADRE-1"): 2.4,
    ("FAC-BHO-01", "MED-SALB-100"): 2.7,
    ("FAC-JAI-01", "MED-PARA-500"): 3.2,
    ("FAC-NAG-01", "MED-ARTE-LUM"): 2.5,
    ("FAC-LKO-01", "MED-HEPA-5K"): 3.4,
    ("FAC-VJA-01", "MED-ORS-WHO"): 2.2,
}

# Dedicated Live Demo Target: starts healthy (~16 days coverage), surplus at HYD-DEP (~55 days)
DEMO_TARGET = ("FAC-VJA-01", "MED-CEFT-1G")
DEMO_DONOR = ("FAC-HYD-DEP", "MED-CEFT-1G")

NEAR_EXPIRY_TARGETS: set[tuple[str, str]] = {
    ("FAC-HYD-DEP", "MED-AMOX-500"),
    ("FAC-DEL-DEP", "MED-ORS-WHO"),
    ("FAC-SRT-DEP", "MED-RL-500"),
    ("FAC-KOL-DEP", "MED-ARTE-LUM"),
    ("FAC-BLR-01", "MED-AZIT-500"),
    ("FAC-MUM-01", "MED-SALB-100"),
}


def _migrate_existing_database(db: DatabaseManager) -> None:
    """Clean legacy labels and migrate redistribution_proposals schema idempotently."""
    with db.session(immediate=True) as conn:
        # 1. Strip (Synthetic) suffixes from facilities, suppliers, alerts, proposals
        conn.execute("UPDATE facilities SET name = REPLACE(name, ' (Synthetic)', '') WHERE name LIKE '%(Synthetic)%'")
        conn.execute("UPDATE suppliers SET name = REPLACE(name, ' (Synthetic)', '') WHERE name LIKE '%(Synthetic)%'")
        conn.execute("UPDATE alerts SET message = REPLACE(message, ' (Synthetic)', '') WHERE message LIKE '%(Synthetic)%'")
        conn.execute(
            "UPDATE redistribution_proposals SET explanation = REPLACE(explanation, ' (Synthetic)', '') WHERE explanation LIKE '%(Synthetic)%'"
        )
        # 2. Replace legacy developer/mock reason strings
        conn.execute(
            """
            UPDATE stock_movements
            SET reason = 'Opening Stock – Central Medical Store',
                created_at = COALESCE(
                    (SELECT b.received_date || 'T09:15:00+05:30' FROM medicine_batches b WHERE b.id = stock_movements.batch_id),
                    created_at
                )
            WHERE reason = 'Initial synthetic baseline inventory receipt'
            """
        )
        conn.execute(
            """
            UPDATE purchase_orders
            SET notes = 'Scheduled replenishment PO in transit'
            WHERE notes = 'Synthetic scheduled replenishment PO in transit'
            """
        )

        # 3. Ensure redistribution_proposals supports 'in_transit' status and in_transit_qty column
        tbl_sql_row = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'redistribution_proposals'"
        ).fetchone()
        tbl_sql = tbl_sql_row["sql"] if tbl_sql_row else ""
        if "'in_transit'" not in tbl_sql or "in_transit_qty" not in tbl_sql:
            conn.execute("PRAGMA foreign_keys = OFF;")
            conn.execute(
                """
                CREATE TABLE redistribution_proposals_new (
                    id TEXT PRIMARY KEY,
                    medicine_id TEXT NOT NULL REFERENCES medicines(id),
                    donor_facility_id TEXT NOT NULL REFERENCES facilities(id),
                    recipient_facility_id TEXT NOT NULL REFERENCES facilities(id),
                    batch_id TEXT NOT NULL REFERENCES medicine_batches(id),
                    proposed_quantity INTEGER NOT NULL CHECK (proposed_quantity > 0),
                    donor_available_before INTEGER NOT NULL,
                    donor_safety_stock INTEGER NOT NULL,
                    recipient_available_before INTEGER NOT NULL,
                    recipient_shortage_qty INTEGER NOT NULL,
                    distance_km REAL NOT NULL,
                    estimated_transport_hours REAL NOT NULL,
                    estimated_transport_cost_inr REAL NOT NULL,
                    priority_score REAL NOT NULL,
                    equity_score REAL NOT NULL,
                    fefo_rank INTEGER NOT NULL DEFAULT 1,
                    explanation TEXT NOT NULL,
                    constraints_json TEXT NOT NULL,
                    auto_approval_eligible INTEGER NOT NULL DEFAULT 0,
                    auto_approval_reason TEXT NOT NULL,
                    status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'auto_approved', 'in_transit', 'completed', 'rejected', 'cancelled')),
                    in_transit_qty INTEGER NOT NULL DEFAULT 0,
                    created_by TEXT NOT NULL,
                    reviewed_by TEXT,
                    reviewed_at TEXT,
                    completed_at TEXT,
                    created_at TEXT NOT NULL,
                    is_demo_scenario INTEGER NOT NULL DEFAULT 0
                )
                """
            )
            in_transit_expr = "in_transit_qty" if "in_transit_qty" in tbl_sql else "0"
            conn.execute(
                f"""
                INSERT INTO redistribution_proposals_new (
                    id, medicine_id, donor_facility_id, recipient_facility_id, batch_id,
                    proposed_quantity, donor_available_before, donor_safety_stock,
                    recipient_available_before, recipient_shortage_qty, distance_km,
                    estimated_transport_hours, estimated_transport_cost_inr,
                    priority_score, equity_score, fefo_rank, explanation, constraints_json,
                    auto_approval_eligible, auto_approval_reason, status, in_transit_qty,
                    created_by, reviewed_by, reviewed_at, completed_at, created_at, is_demo_scenario
                )
                SELECT
                    id, medicine_id, donor_facility_id, recipient_facility_id, batch_id,
                    proposed_quantity, donor_available_before, donor_safety_stock,
                    recipient_available_before, recipient_shortage_qty, distance_km,
                    estimated_transport_hours, estimated_transport_cost_inr,
                    priority_score, equity_score, fefo_rank, explanation, constraints_json,
                    auto_approval_eligible, auto_approval_reason, status, {in_transit_expr},
                    created_by, reviewed_by, reviewed_at, completed_at, created_at, is_demo_scenario
                FROM redistribution_proposals
                """
            )
            conn.execute("DROP TABLE redistribution_proposals")
            conn.execute("ALTER TABLE redistribution_proposals_new RENAME TO redistribution_proposals")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_proposals_status ON redistribution_proposals(status)")
            conn.execute("PRAGMA foreign_keys = ON;")

        # 4. Normalize legacy transport costs to realistic inter-facility courier rates (INR 250-800)
        conn.execute(
            """
            UPDATE redistribution_proposals
            SET estimated_transport_cost_inr = ROUND(MIN(800.0, MAX(250.0, 220.0 + distance_km * 0.45 + proposed_quantity * 0.15)), 2)
            WHERE estimated_transport_cost_inr > 800.0
            """
        )
        conn.execute(
            """
            UPDATE transfer_records
            SET transport_cost_inr = COALESCE(
                (SELECT p.estimated_transport_cost_inr FROM redistribution_proposals p WHERE p.id = transfer_records.proposal_id),
                ROUND(MIN(800.0, MAX(250.0, 250.0 + quantity_transferred * 0.15)), 2)
            )
            WHERE transport_cost_inr > 800.0
            """
        )


def _seed_database_unlocked(db: DatabaseManager | None = None, force_reset: bool = False) -> bool:
    """Populate the database idempotently with deterministic Indian synthetic data.

    Returns True if seeding ran, False if data already existed and force_reset=False.
    """
    db = db or get_db()
    db.init_schema()

    with db.read_only() as conn:
        count_row = conn.execute("SELECT COUNT(*) AS cnt FROM facilities").fetchone()
        if count_row and count_row["cnt"] > 0 and not force_reset:
            _migrate_existing_database(db)
            return False

    rng = random.Random(SEED)
    np_rng = np.random.default_rng(SEED)
    today = date.today()
    now_iso = datetime.now(timezone.utc).isoformat()

    with db.session(immediate=True) as conn:
        if force_reset:
            tables = [
                "demo_state",
                "audit_events",
                "simulation_scenarios",
                "data_quality_issues",
                "alerts",
                "transfer_records",
                "redistribution_proposals",
                "purchase_orders",
                "stock_movements",
                "consumption_history",
                "medicine_batches",
                "medicines",
                "suppliers",
                "users",
                "facilities",
                "app_settings",
            ]
            for tbl in tables:
                conn.execute(f"DELETE FROM {tbl}")

        # 1. Facilities
        conn.executemany(
            """
            INSERT INTO facilities (
                id, code, name, facility_type, city, state, region,
                latitude, longitude, bed_capacity, daily_patient_load,
                criticality_tier, equity_weight, has_cold_chain, storage_capacity_units, is_synthetic
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
            """,
            FACILITIES,
        )

        # 2. Users (Argon2id hashed passwords)
        for u in DEMO_USERS:
            conn.execute(
                """
                INSERT INTO users (id, username, full_name, email, password_hash, role, facility_id, is_active, is_demo_account, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?)
                """,
                (
                    u["id"],
                    u["username"],
                    u["full_name"],
                    u["email"],
                    hash_password(u["plain_password"]),
                    u["role"],
                    u["facility_id"],
                    now_iso,
                ),
            )

        # 3. Suppliers & Medicines
        conn.executemany(
            "INSERT INTO suppliers (id, name, city, state, avg_lead_time_days, reliability_score, min_order_qty) VALUES (?, ?, ?, ?, ?, ?, ?)",
            SUPPLIERS,
        )
        conn.executemany(
            """
            INSERT INTO medicines (
                id, code, generic_name, category, therapeutic_class, unit,
                essentiality, requires_cold_chain, unit_cost_inr,
                emergency_procurement_multiplier, primary_supplier_id, min_shelf_life_days
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            MEDICINES,
        )

        supplier_lead = {s[0]: s[4] for s in SUPPLIERS}
        batch_rows: list[tuple] = []
        consumption_rows: list[tuple] = []
        movement_rows: list[tuple] = []
        po_rows: list[tuple] = []
        dq_rows: list[tuple] = []

        batch_seq = 1
        po_seq = 1
        mov_seq = 1

        for fac in FACILITIES:
            fac_id, _, _, fac_type, _, _, _, _, _, beds, load, _, _, has_cold, _ = fac
            is_depot = fac_type == "Regional Depot"

            for med in MEDICINES:
                med_id, _, _, category, _, unit, essentiality, req_cold, _, _, sup_id, _ = med
                # Remote PHCs without cold chain skip cold-chain meds except 1 intentional DQ check
                if req_cold and not has_cold:
                    continue
                # PHCs carry critical_essential + essential primary care medicines (~24 meds)
                if fac_type == "PHC" and essentiality == "supportive":
                    continue
                if fac_type == "PHC" and category == "Emergency & ICU" and med_id not in ("MED-ADRE-1", "MED-ATRO-06", "MED-DEXA-4"):
                    continue

                # Determine realistic daily consumption
                if is_depot:
                    # Depots hold hub reserve, very low direct consumption
                    base_daily = 3.0 + rng.uniform(0.5, 2.5)
                else:
                    scale = max(0.25, load / 450.0)
                    cat_base = {
                        "Analgesics": 38.0,
                        "Gastrointestinal": 30.0,
                        "Antibiotics": 18.0,
                        "IV Fluids": 22.0,
                        "Endocrine": 20.0,
                        "Cardiovascular": 16.0,
                        "Maternal & Pediatric": 14.0,
                        "Respiratory": 10.0,
                        "Emergency & ICU": 6.0,
                        "Antimalarial": 11.0,
                        "Vaccines": 4.0,
                        "Infectious Disease": 15.0,
                    }.get(category, 12.0)
                    base_daily = max(2.0, round(cat_base * scale * rng.uniform(0.75, 1.25), 1))

                # Edge case 1: Sparse new medicine history (only 4 days)
                is_sparse_edge = (fac_id == "FAC-PAT-01" and med_id == "MED-MERO-1G")
                # Edge case 2: Zero / intermittent demand
                is_zero_edge = (fac_id == "FAC-JAI-02" and med_id == "MED-RABI-VAC") or (fac_id == "FAC-PAT-02" and med_id == "MED-RABI-VAC")
                # Edge case 3: Missing consumption history gaps
                has_missing_gaps = (fac_id == "FAC-LKO-01" and med_id == "MED-METF-500")
                # Edge case 4: Unusual consumption spike in history
                has_spike_outlier = (fac_id == "FAC-CHD-01" and med_id == "MED-CIPR-500")
                # Edge case 5: Censored / hidden demand (shelf emptied -> recent consumption dropped to 0)
                is_censored_edge = (fac_id == "FAC-PAT-02" and med_id == "MED-ZINC-20")

                if (fac_id, med_id) == DEMO_TARGET:
                    base_daily = 16.0

                days_history = 4 if is_sparse_edge else 60
                for d_back in range(days_history, 0, -1):
                    rec_date = today - timedelta(days=d_back)
                    if has_missing_gaps and d_back in (12, 13, 27):
                        continue
                    note_txt = None
                    if is_zero_edge:
                        qty = float(rng.choice([0, 0, 0, 0, 1]))
                    elif is_censored_edge and d_back <= 3:
                        qty = 0.0
                        note_txt = "Stockout — recorded consumption dropped to zero (censored demand)"
                    else:
                        weekday_factor = 0.82 if rec_date.weekday() == 6 else (1.10 if rec_date.weekday() in (0, 1) else 1.0)
                        noise = float(np_rng.normal(1.0, 0.14))
                        qty = max(0.0, round(base_daily * weekday_factor * noise, 1))
                        if has_spike_outlier and d_back == 8:
                            qty = round(base_daily * 4.4, 1)
                    consumption_rows.append((fac_id, med_id, rec_date.isoformat(), qty, 0, note_txt))

                # Determine stock coverage target
                if is_censored_edge:
                    target_days = 1.9
                elif (fac_id, med_id) in SHORTAGE_TARGETS:
                    target_days = SHORTAGE_TARGETS[(fac_id, med_id)]
                elif (fac_id, med_id) == DEMO_TARGET:
                    target_days = 16.0
                elif (fac_id, med_id) == DEMO_DONOR:
                    target_days = 65.0
                elif is_depot:
                    target_days = rng.uniform(35.0, 62.0)
                elif fac_type == "Tertiary":
                    target_days = rng.uniform(14.0, 32.0)
                else:
                    target_days = rng.uniform(10.0, 22.0)

                total_stock = max(8, int(round(base_daily * target_days)))
                if (fac_id, med_id) == DEMO_DONOR:
                    total_stock = 900

                # Split into 1 or 2 batches (Depots & Tertiary often have 2 batches for FEFO)
                split_two = (is_depot or fac_type == "Tertiary" or (fac_id, med_id) in NEAR_EXPIRY_TARGETS) and total_stock >= 40
                if split_two:
                    b1_qty = int(round(total_stock * 0.42))
                    b2_qty = total_stock - b1_qty
                    if (fac_id, med_id) in NEAR_EXPIRY_TARGETS:
                        exp1 = (today + timedelta(days=rng.randint(11, 22))).isoformat()
                    else:
                        exp1 = (today + timedelta(days=rng.randint(55, 140))).isoformat()
                    exp2 = (today + timedelta(days=rng.randint(180, 420))).isoformat()
                    batches_spec = [(b1_qty, exp1, 120), (b2_qty, exp2, 30)]
                else:
                    exp_days = rng.randint(120, 390)
                    # Intentional DQ anomaly: missing expiry on 1 batch
                    exp_val = None if (fac_id == "FAC-NAG-01" and med_id == "MED-PANT-40") else (today + timedelta(days=exp_days)).isoformat()
                    batches_spec = [(total_stock, exp_val, 45)]

                for b_qty, exp_str, mfg_ago in batches_spec:
                    b_id = f"BAT-{batch_seq:05d}"
                    b_num = f"IN-{med['1'] if isinstance(med, dict) else med[1][-4:]}-{batch_seq:04d}"
                    if fac_id == "FAC-PUN-01" and med_id == "MED-ONDA-4":
                        b_num = ""  # Intentional DQ anomaly: missing batch tag
                    mfg_date = (today - timedelta(days=mfg_ago + rng.randint(10, 60))).isoformat()
                    rcv_date = (today - timedelta(days=rng.randint(5, 40))).isoformat()
                    batch_rows.append((b_id, b_num, fac_id, med_id, b_qty, unit, mfg_date, exp_str, rcv_date, "procurement", 0))
                    movement_rows.append((
                        f"MOV-{mov_seq:06d}",
                        fac_id,
                        med_id,
                        b_id,
                        "receipt",
                        b_qty,
                        0,
                        b_qty,
                        "Opening Stock – Central Medical Store",
                        "usr-admin-01",
                        f"{rcv_date}T09:15:00+05:30",
                    ))
                    batch_seq += 1
                    mov_seq += 1

                # Create realistic Open POs for roughly half of moderate/low-stock items (excluding critical demo/shortage gaps where transfer is preferred, plus a few covered ones)
                lead_days = supplier_lead.get(sup_id, 4)
                if (fac_id, med_id) in {("FAC-JAI-01", "MED-PARA-500"), ("FAC-LKO-01", "MED-HEPA-5K"), ("FAC-BHO-01", "MED-SALB-100"), ("FAC-DEL-01", "MED-MERO-1G"), ("FAC-AMD-01", "MED-METF-500"), ("FAC-CHE-01", "MED-INSU-REG")}:
                    po_qty = int(round(base_daily * 18))
                    po_rows.append((
                        f"PO-2026-{po_seq:04d}",
                        fac_id,
                        med_id,
                        sup_id,
                        max(100, po_qty),
                        (today - timedelta(days=2)).isoformat(),
                        (today + timedelta(days=max(1, lead_days - 2))).isoformat(),
                        "in_transit",
                        1,
                        "Scheduled replenishment PO in transit",
                    ))
                    po_seq += 1

        conn.executemany(
            """
            INSERT INTO medicine_batches (
                id, batch_number, facility_id, medicine_id, quantity_available, unit,
                manufacture_date, expiry_date, received_date, source_type, is_quarantined
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            batch_rows,
        )
        conn.executemany(
            """
            INSERT INTO consumption_history (facility_id, medicine_id, record_date, quantity_consumed, is_missing_imputed, notes)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            consumption_rows,
        )
        conn.executemany(
            """
            INSERT INTO stock_movements (
                id, facility_id, medicine_id, batch_id, movement_type,
                quantity_delta, previous_qty, new_qty, reason, performed_by, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            movement_rows,
        )
        conn.executemany(
            """
            INSERT INTO purchase_orders (
                id, facility_id, medicine_id, supplier_id, quantity_ordered,
                order_date, expected_delivery_date, status, is_simulated, notes
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            po_rows,
        )

        # 4. Seed baseline settings & demo state (Emergency Auto-Approval ALWAYS defaults OFF)
        settings_rows = [
            ("emergency_auto_approval", "false", "system", now_iso),
            ("auto_approval_max_units", "800", "system", now_iso),
            ("min_transfer_shelf_life_days", "14", "system", now_iso),
            ("forecast_default_horizon", "7", "system", now_iso),
            ("equity_priority_weight", "0.35", "system", now_iso),
        ]
        conn.executemany(
            "INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)",
            settings_rows,
        )

        conn.execute(
            """
            INSERT INTO demo_state (
                id, is_active, current_step, target_facility_id, target_medicine_id,
                donor_facility_id, proposal_id, baseline_snapshot_json, updated_at
            ) VALUES (1, 0, 0, ?, ?, ?, NULL, NULL, ?)
            """,
            (DEMO_TARGET[0], DEMO_TARGET[1], DEMO_DONOR[0], now_iso),
        )

        # 5. Initial Audit Entry
        conn.execute(
            """
            INSERT INTO audit_events (
                id, user_id, username, role, action, entity_type, entity_id,
                facility_id, medicine_id, quantity, previous_state, new_state,
                reason, was_auto_approved, metadata_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, 0, ?, ?)
            """,
            (
                "AUD-SEED-0001",
                "system",
                "system",
                "network_admin",
                "SYSTEM_SEED_INITIALIZED",
                "database",
                "synthetic-network-v1",
                "initialized",
                "Initialized reproducible synthetic Indian healthcare supply dataset (seed=42, emergency_auto_approval=OFF).",
                json.dumps({"seed": SEED, "facilities": len(FACILITIES), "medicines": len(MEDICINES), "batches": len(batch_rows)}),
                now_iso,
            ),
        )

    return True


# Serialize schema checks and deterministic seeding within one Python worker.
from threading import Lock

_seed_lock = Lock()


def seed_database(db: DatabaseManager | None = None, force_reset: bool = False) -> bool:
    """Thread-safe wrapper for local and serverless startup initialization."""
    with _seed_lock:
        return _seed_database_unlocked(db=db, force_reset=force_reset)
