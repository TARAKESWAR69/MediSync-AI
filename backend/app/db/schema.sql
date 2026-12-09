-- Doctor Babu Relational Schema (SQLite, PostgreSQL-compatible design)
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('network_admin', 'hospital_admin', 'pharmacist', 'supply_chain_manager')),
    facility_id TEXT REFERENCES facilities(id) ON DELETE SET NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    is_demo_account INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS facilities (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    facility_type TEXT NOT NULL CHECK (facility_type IN ('Tertiary', 'District', 'CHC', 'PHC', 'Regional Depot')),
    city TEXT NOT NULL,
    state TEXT NOT NULL,
    region TEXT NOT NULL,
    latitude REAL NOT NULL,
    longitude REAL NOT NULL,
    bed_capacity INTEGER NOT NULL DEFAULT 0,
    daily_patient_load INTEGER NOT NULL DEFAULT 0,
    criticality_tier INTEGER NOT NULL DEFAULT 2 CHECK (criticality_tier BETWEEN 1 AND 4),
    equity_weight REAL NOT NULL DEFAULT 1.0,
    has_cold_chain INTEGER NOT NULL DEFAULT 1,
    storage_capacity_units INTEGER NOT NULL DEFAULT 50000,
    is_synthetic INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS suppliers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    city TEXT NOT NULL,
    state TEXT NOT NULL,
    avg_lead_time_days INTEGER NOT NULL CHECK (avg_lead_time_days > 0),
    reliability_score REAL NOT NULL CHECK (reliability_score BETWEEN 0 AND 1),
    min_order_qty INTEGER NOT NULL DEFAULT 100
);

CREATE TABLE IF NOT EXISTS medicines (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    generic_name TEXT NOT NULL,
    category TEXT NOT NULL,
    therapeutic_class TEXT NOT NULL,
    unit TEXT NOT NULL,
    essentiality TEXT NOT NULL CHECK (essentiality IN ('critical_essential', 'essential', 'supportive')),
    requires_cold_chain INTEGER NOT NULL DEFAULT 0,
    unit_cost_inr REAL NOT NULL CHECK (unit_cost_inr >= 0),
    emergency_procurement_multiplier REAL NOT NULL DEFAULT 1.45,
    primary_supplier_id TEXT NOT NULL REFERENCES suppliers(id),
    min_shelf_life_days INTEGER NOT NULL DEFAULT 30
);

CREATE TABLE IF NOT EXISTS medicine_batches (
    id TEXT PRIMARY KEY,
    batch_number TEXT NOT NULL,
    facility_id TEXT NOT NULL REFERENCES facilities(id) ON DELETE CASCADE,
    medicine_id TEXT NOT NULL REFERENCES medicines(id) ON DELETE CASCADE,
    quantity_available INTEGER NOT NULL,
    unit TEXT NOT NULL,
    manufacture_date TEXT,
    expiry_date TEXT,
    received_date TEXT NOT NULL,
    source_type TEXT NOT NULL DEFAULT 'procurement',
    is_quarantined INTEGER NOT NULL DEFAULT 0,
    UNIQUE (batch_number, facility_id, medicine_id)
);

CREATE TABLE IF NOT EXISTS consumption_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    facility_id TEXT NOT NULL REFERENCES facilities(id) ON DELETE CASCADE,
    medicine_id TEXT NOT NULL REFERENCES medicines(id) ON DELETE CASCADE,
    record_date TEXT NOT NULL,
    quantity_consumed REAL NOT NULL,
    is_missing_imputed INTEGER NOT NULL DEFAULT 0,
    notes TEXT,
    UNIQUE (facility_id, medicine_id, record_date)
);

CREATE TABLE IF NOT EXISTS stock_movements (
    id TEXT PRIMARY KEY,
    facility_id TEXT NOT NULL REFERENCES facilities(id) ON DELETE CASCADE,
    medicine_id TEXT NOT NULL REFERENCES medicines(id) ON DELETE CASCADE,
    batch_id TEXT REFERENCES medicine_batches(id) ON DELETE SET NULL,
    movement_type TEXT NOT NULL CHECK (movement_type IN ('receipt', 'consumption', 'adjustment', 'transfer_out', 'transfer_in', 'expiry_writeoff', 'demo_spike')),
    quantity_delta INTEGER NOT NULL,
    previous_qty INTEGER NOT NULL,
    new_qty INTEGER NOT NULL,
    reason TEXT NOT NULL,
    performed_by TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS purchase_orders (
    id TEXT PRIMARY KEY,
    facility_id TEXT NOT NULL REFERENCES facilities(id) ON DELETE CASCADE,
    medicine_id TEXT NOT NULL REFERENCES medicines(id) ON DELETE CASCADE,
    supplier_id TEXT NOT NULL REFERENCES suppliers(id),
    quantity_ordered INTEGER NOT NULL CHECK (quantity_ordered > 0),
    order_date TEXT NOT NULL,
    expected_delivery_date TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('open', 'in_transit', 'received', 'cancelled')),
    is_simulated INTEGER NOT NULL DEFAULT 1,
    notes TEXT
);

CREATE TABLE IF NOT EXISTS redistribution_proposals (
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
);

CREATE TABLE IF NOT EXISTS transfer_records (
    id TEXT PRIMARY KEY,
    proposal_id TEXT NOT NULL UNIQUE REFERENCES redistribution_proposals(id),
    medicine_id TEXT NOT NULL REFERENCES medicines(id),
    donor_facility_id TEXT NOT NULL REFERENCES facilities(id),
    recipient_facility_id TEXT NOT NULL REFERENCES facilities(id),
    donor_batch_id TEXT NOT NULL REFERENCES medicine_batches(id),
    recipient_batch_id TEXT NOT NULL REFERENCES medicine_batches(id),
    quantity_transferred INTEGER NOT NULL CHECK (quantity_transferred > 0),
    wastage_avoided_units INTEGER NOT NULL DEFAULT 0,
    estimated_value_saved_inr REAL NOT NULL DEFAULT 0.0,
    transport_cost_inr REAL NOT NULL DEFAULT 0.0,
    was_auto_approved INTEGER NOT NULL DEFAULT 0,
    executed_by TEXT NOT NULL,
    executed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alerts (
    id TEXT PRIMARY KEY,
    dedup_key TEXT NOT NULL UNIQUE,
    category TEXT NOT NULL CHECK (category IN ('stockout_risk', 'expiry_warning', 'emergency_procurement', 'pending_approval', 'data_quality', 'workflow_status')),
    severity TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'moderate', 'low')),
    facility_id TEXT REFERENCES facilities(id) ON DELETE CASCADE,
    medicine_id TEXT REFERENCES medicines(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    target_roles_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'acknowledged', 'resolved')) DEFAULT 'active',
    acknowledged_by TEXT,
    acknowledged_at TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS data_quality_issues (
    id TEXT PRIMARY KEY,
    issue_type TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'moderate', 'low')),
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    facility_id TEXT REFERENCES facilities(id) ON DELETE CASCADE,
    medicine_id TEXT REFERENCES medicines(id) ON DELETE CASCADE,
    description TEXT NOT NULL,
    suggested_fix TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'ignored')) DEFAULT 'open',
    resolved_by TEXT,
    resolved_at TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS simulation_scenarios (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    scenario_type TEXT NOT NULL,
    parameters_json TEXT NOT NULL,
    summary_json TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_events (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    username TEXT NOT NULL,
    role TEXT NOT NULL,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    facility_id TEXT,
    medicine_id TEXT,
    quantity INTEGER,
    previous_state TEXT,
    new_state TEXT,
    reason TEXT NOT NULL,
    was_auto_approved INTEGER NOT NULL DEFAULT 0,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS demo_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    is_active INTEGER NOT NULL DEFAULT 0,
    current_step INTEGER NOT NULL DEFAULT 0,
    target_facility_id TEXT,
    target_medicine_id TEXT,
    donor_facility_id TEXT,
    proposal_id TEXT,
    baseline_snapshot_json TEXT,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_batches_facility_med ON medicine_batches(facility_id, medicine_id);
CREATE INDEX IF NOT EXISTS idx_batches_expiry ON medicine_batches(expiry_date);
CREATE INDEX IF NOT EXISTS idx_consumption_fac_med_date ON consumption_history(facility_id, medicine_id, record_date);
CREATE INDEX IF NOT EXISTS idx_proposals_status ON redistribution_proposals(status);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_alerts_status ON alerts(status);
