# MediSync AI — Complete Healthcare Supply Intelligence Platform

> **Decision-Support Prototype Notice**: MediSync AI uses reproducible **synthetic Indian healthcare network data** (`seed=42`) and **simulated operational workflows**. It does not connect to real hospital systems, place real purchase orders, execute real medicine transfers, or replace licensed pharmacists, healthcare administrators, or clinical judgement.

---

## 1. Challenge Vertical

**The Last-Mile Healthcare Crisis: Preventing Essential Medicine Stockouts Before They Happen.**

---

## 2. Problem Statement

Last-mile healthcare facilities—especially rural Primary Health Centres (PHCs) and Community Health Centres (CHCs)—frequently experience essential medicine stockouts due to sudden patient surges, supplier lead-time delays, manual spreadsheet forecasting, and uncoordinated regional silos. Simultaneously, nearby regional depots or tertiary hospitals often hold excess or near-expiry batches that expire unused while peripheral clinics run dry.

---

## 3. Solution Overview

**MediSync AI** is a CPU-friendly, explainable healthcare supply-chain intelligence platform built to predict and prevent essential medicine stockouts across multi-tier Indian healthcare networks (`Tertiary`, `District`, `CHC`, `PHC`, and `Regional Depots`) before patients are affected.

It helps healthcare networks answer five operational questions:
1. **Which essential medicines are at risk of running out?**
2. **Where and when will shortages occur?**
3. **Which facilities have safely transferable surplus stock?**
4. **What action should be taken to prevent the shortage?**
5. **How much medicine wastage and emergency procurement can be avoided (in ₹ INR)?**

---

## 4. Chosen Approach & Implemented Logic

Every prediction and recommendation is computed deterministically from SQLite inventory, batch, and consumption tables:

- **Demand Forecasting (`backend/app/services/forecasting.py`)**:
  - Aligns facility consumption on a daily calendar grid and applies **empty-shelf (censored) demand correction** when zero-dispensing days coincide with stockouts.
  - Evaluates walk-forward holdout MAE/RMSE/WAPE across **Moving Average (7d)**, **Weighted Moving Average (7d)**, **Exponential Smoothing**, **Day-of-Week Seasonal Adjustment**, and **Ridge Autoregression** (`scikit-learn`), with explicit Sparse-History, Intermittent/Zero-Demand, and Surge-Responsive fallbacks.
  - Computes prediction reliability (`High` / `Medium` / `Low`) independently of stockout severity.
- **Safety Stock & Reorder Point (`backend/app/services/risk_engine.py`)**:
  - $\text{Safety Stock} = \max(\lceil 2 \cdot \text{ADD} \rceil, \lceil z \cdot \sigma_d \cdot \sqrt{L} \rceil)$ ($z=1.65$ critical essential, $1.28$ essential, $1.04$ supportive).
  - $\text{ROP} = \lceil \text{ADD} \cdot L + \text{Safety Stock} \rceil$, accounting for open incoming purchase orders.
- **FEFO & Equity-Aware Redistribution (`backend/app/services/redistribution.py`)**:
  - Prioritizes donor batches earliest-expiry-first (**FEFO**), verifies cold-chain compatibility and Haversine road-distance transit feasibility, strictly blocks transfers that would shift a shortage to the donor (`sender.after_stock >= sender.safety_stock`), and boosts rural `PHC`/`CHC` equity priority.
  - Models realistic inter-facility courier rates (`₹250–₹800` per transfer) and tracks two-stage transfer execution (`Approved` → `In-Transit` → `Delivered`).
- **Emergency Auto-Approval Policy**:
  - Defaults **OFF**; toggleable only by `network_admin` with confirmation and audit logging; auto-approves simulated proposals only when all 7 safety criteria pass.
- **Procurement & Expiry Rescue (`backend/app/services/procurement.py`, `expiry_rescue.py`)**:
  - Computes PO-aware reorder quantities (`max(MOQ, Target Stock − (Usable Stock + Open POs))`) and identifies near-expiry batches with rescuable value.
- **Impact & Savings (`backend/app/services/impact.py`)**:
  - Separates **Completed Workflow Impact** from **Potential Impact**: $\text{Net Savings} = \text{Expiry Value Saved} + \text{Emergency Procurement Premium Avoided} - \text{Estimated Transport Cost}$, with an itemized per-transfer breakdown.

---

## 5. System Architecture

```mermaid
flowchart LR
  UI["React 18 + TypeScript + Tailwind (Vite)"] -->|JWT Bearer / REST| API["FastAPI Backend + RBAC Middleware"]
  API --> ENG["Intelligence Engine (Forecasting, Risk, FEFO, Impact)"]
  ENG --> DB[("SQLite WAL Database")]
  API -->|Optional Server-Side Failover| GEM["Gemini API (MediFlow Copilot & AI Brief)"]
```

- **Frontend (`frontend/`)**: React 18, TypeScript, Vite, Tailwind CSS, Recharts, Leaflet (with offline India schematic fallback), Lucide, Framer Motion, Vitest, React Testing Library.
- **Backend (`backend/`)**: Python 3.12+, FastAPI, Pydantic v2, Pandas, NumPy, Scikit-learn (`Ridge`), Argon2id (`argon2-cffi`), PyJWT, Pytest.
- **Database**: SQLite (WAL mode, `FOREIGN KEY` constraints, `BEGIN IMMEDIATE` transactional transfers, PostgreSQL-ready `DatabaseManager`).

---

## 6. How the Solution Works (End-to-End Workflow)

1. **Overview**: Calm command centre displaying 4 KPIs, an AI immediate-attention brief, Low Stock & Pending Transfer alerts, and Recent Activity.
2. **Inventory**: Monitor **Medicine Stock**, **Expiry & Waste Prevention** (FEFO rescue staging), **History** (stock movements), and **Checks** (data-quality anomaly drawer with audited fixes).
3. **Prevent Shortages**: Review upcoming stockout predictions, click **Order replenishment →** (pre-filled PO drawer), **Monitor →** (burn rate, days-to-stockout, 7–30d trend chart, custom watch alert), **What-If Test** (non-destructive crisis simulator), or **Ask MediFlow**.
4. **Transfers**: Review sender/receiver safety checks, approve/reject proposals, and execute two-stage **In-Transit → Confirm Delivery** transfers.
5. **More**: Access **Procurement** (place orders, view/download PO receipts, receive shipments directly into inventory), **Reports** (Savings & Impact with completed-transfer breakdown), **Alerts**, **Healthcare Network** map, **Administration**, and **Settings** (EN/HI/TE & Light/Dark theme).

---

### Try a facility-specific planning question

Open **Prevent Shortages → Ask MediFlow** and ask “How much Amoxicillin is available at Krishna Valley CHC in 11 days?” The answer identifies the matching facility and medicine, reports current usable stock, and uses the requested planning horizon for the risk estimate. Ask “What about in 3 days?” to recompute the same facility and medicine query over a shorter horizon. Both replies report the stock currently on hand.

Before this update, chats shared one storage key across demo accounts. Opening the updated Copilot clears that unassigned history.

The deterministic path runs locally against the synthetic database. With Gemini configured, the server sends a synthetic network snapshot and up to six recent messages to the provider for an optional explanation. Localized starter buttons select the same supply queries in English, Hindi, and Telugu. Free-text deterministic matching and deterministic answers use English. The browser keeps the latest 40 chat messages per demo account on that device. Switching roles selects that account’s history, and Clear chat removes the current conversation.

## 7. Key Implemented Capabilities

- Role-based access control (`network_admin`, `hospital_admin`, `pharmacist`, `supply_chain_manager`) enforced server-side on every endpoint.
- Multi-model demand forecasting with empty-shelf censored-demand correction.
- Donor safety-stock protection and FEFO batch selection.
- Non-destructive What-If crisis simulation (`Dengue Spike`, `Supplier Delay`, `Road Closure`, etc.).
- Audited data-quality anomaly detection and resolution.
- Closed-loop simulated PO creation, PDF/PNG receipt export, and shipment receiving.
- Grounded MediFlow Copilot (works deterministically offline; optional Gemini rephrasing via server-side environment variables).

---

## 8. Installation & Environment Configuration

### Prerequisites
- Python 3.12+
- Node.js 20+ and npm

### Backend Setup
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
copy .env.example .env
```
Edit `backend/.env` as needed (never commit `.env` or real API keys):
- `MEDISYNC_ENV=development`
- `MEDISYNC_DB_PATH=./data/medisync_ai.db`
- `MEDISYNC_JWT_SECRET=<random-32-plus-byte-secret>`
- `MEDISYNC_CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173`
- `GEMINI_API_KEY=` *(optional; leave empty for deterministic offline mode)*

### Frontend Setup
```powershell
cd frontend
npm ci
copy .env.example .env
```

---

## 9. Running Locally

```powershell
# Terminal 1 — Backend API (port 8000)
cd backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --port 8000

# Terminal 2 — Frontend UI (port 5173)
cd frontend
npm run dev
```
Open `http://localhost:5173`.

### Synthetic Demo Access
The prototype includes 4 pre-seeded synthetic role accounts selectable from the top-right user menu (no production credentials):
- `admin_ananya` — Network Administrator (full network & auto-approval policy)
- `hosp_vikram` — Hospital Administrator (scoped to Krishna Valley CHC, Vijayawada)
- `pharm_meera` — Pharmacist (scoped to Kaveri Institute, Bengaluru)
- `scm_arjun` — Supply Chain Manager (network shortages, transfers, procurement, simulations)

---

## 10. Testing

```powershell
# Backend tests (Pytest)
cd backend
.\.venv\Scripts\python.exe -m pytest -v

# Frontend tests & production build (Vitest + TypeScript + Vite)
cd ..\frontend
npm test
npm run build
```

---

## 11. Deployment

- **Local integration** uses SQLite. Build the frontend and run `python -m uvicorn index:app` from the repository root with the backend environment activated to serve both the UI and API on one origin.
- **Vercel** uses the root `vercel.json` and `index.py`. Configure `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, and a private `MEDISYNC_JWT_SECRET` in the project environment. The Vercel database adapter uses Turso for shared state across instances.
- **Docker Compose** starts the local API and Vite UI with `docker compose up --build` from the repository root. Open `http://localhost:5173`. The frontend container proxies API requests to the backend service.

---

## 12. Security Practices

- Argon2id password hashing (`argon2-cffi`) and HS256 JWT sessions (`PyJWT`).
- Server-side RBAC permission checks on every API route.
- Parameterized SQLite queries and `BEGIN IMMEDIATE` transactional transfer locks.
- Append-only audit log for approvals, stock adjustments, POs, data-quality fixes, and policy toggles.
- Security response headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`).
- Secrets loaded strictly from environment variables; `.env` files, databases, virtual environments, and build outputs are excluded via `.gitignore`.

---

## 13. Assumptions & Limitations

- Uses reproducible synthetic Indian healthcare data (`seed=42`, 24 facilities, 36 essential medicines, 6 suppliers) and simulated workflows; does not execute real shipments or vendor orders.
- Transit duration uses Haversine road-distance estimates without live traffic or weather feeds.
- MediFlow Copilot runs deterministically offline using live database intelligence; optional Gemini rephrasing requires a server-side `GEMINI_API_KEY`.
- Custom low-stock watch alerts in **Prevent Shortages > Monitor** are persisted in browser `localStorage`.
