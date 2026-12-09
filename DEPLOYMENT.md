# Deploy MediSync AI to Vercel

This repository deploys its React/Vite frontend and FastAPI backend through one Vercel project and one domain. Existing API routes remain under /api/*; the root FastAPI entrypoint serves the built frontend. No Render service is used.

## Vercel project settings

1. In Vercel, choose Add New → Project and import TARAKESWAR69/MediSync-AI from GitHub.
2. Set Root Directory to ./ (the repository root).
3. Select the FastAPI framework preset if Vercel does not detect it automatically.
4. Use these commands:
   - Install Command: pip install -r requirements.txt && npm ci --prefix frontend
   - Build Command: npm run build --prefix frontend
   - Output Directory: leave unset. FastAPI serves frontend/dist after the build.
5. Add the server environment variables below for Production, Preview, and Development as appropriate, then deploy.

The root requirements.txt includes backend/requirements.txt; .python-version selects Python 3.12. Vercel detects index.py as the Python FastAPI entrypoint. Vite compiles the frontend from frontend/ into frontend/dist/.

## Environment variables

Set these in Project → Settings → Environment Variables. Keep them server-side; never add backend secrets to a VITE_* variable.

| Variable | Required | Value |
| --- | --- | --- |
| MEDISYNC_ENV | Yes | production |
| MEDISYNC_JWT_SECRET | Yes | A unique random secret with at least 32 bytes. Generate locally with python -c "import secrets; print(secrets.token_urlsafe(48))"; paste the result into Vercel without committing it. |
| MEDISYNC_DB_PATH | Optional | Defaults to /tmp/medisync_ai.db on Vercel. Set it explicitly if you want the ephemeral demo behavior to be clear. |
| MEDISYNC_CORS_ORIGINS | Optional | Leave unset for same-origin frontend/API traffic. Otherwise, set a comma-separated exact origin allowlist. |
| GEMINI_API_KEY | Optional | Add only if enabling the existing server-side Gemini integration. |
| GEMINI_API_KEY_FALLBACK_1, GEMINI_API_KEY_FALLBACK_2 | Optional | Existing optional server-side Gemini fallback keys. |

The entrypoint requires MEDISYNC_JWT_SECRET at runtime so tokens remain verifiable across warm invocations. No database credentials are needed for synthetic demo mode.

## Database behavior and persistence

The application uses SQLite with WAL mode, foreign keys, transactions, and a deterministic synthetic seeder. On Vercel, the default path is /tmp/medisync_ai.db, the writable temporary directory. Startup initializes the schema and synthetic dataset when the instance database is empty. Initialization is serialized within one Python worker.

Vercel Functions have an ephemeral filesystem. /tmp can be reused by a warm function instance, but it is not durable, shared across scaled instances, or guaranteed to survive a new deployment or cold start. Demo mutations can disappear or differ between instances. This SQLite configuration is suitable for a reproducible demonstration only; it is not persistent production storage.

The inspected DatabaseManager is SQLite-specific. It does not currently implement a PostgreSQL driver or SQL dialect, so Neon or Supabase cannot be enabled by adding credentials alone. Persistent multi-instance use requires implementing and testing a database adapter and migrations, then configuring a managed database. No provider account or payment details are required for the initial demo deployment.

## API and frontend routing

- Root index.py imports the existing FastAPI application.
- Existing API routes, including /api/health, are registered before the SPA mount.
- Unknown /api routes return a JSON 404 and cannot fall through to index.html.
- The frontend build is served from /. Built files are returned directly, while extensionless browser navigation paths return index.html for React Router. Missing asset paths return 404.
- Frontend API calls use relative paths and the same domain. Keep VITE_API_BASE_URL blank in Vercel. Local development continues to use Vite's /api proxy to FastAPI at http://127.0.0.1:8000.

## Deploy and verify

1. Connect the GitHub repository to Vercel with the repository root as above.
2. Add the required environment variables and deploy.
3. Open https://<your-project>.vercel.app/api/health. A JSON object with "status": "ok" confirms API routing.
4. Open the site root and refresh a nested frontend route. It should return the React application.
5. Open a missing API path such as /api/not-a-route; it should return JSON with HTTP 404, not HTML.
6. Use the demo account selector to sign in. Data and mutations are synthetic and can reset when Vercel replaces or scales a function instance.

Vercel creates Preview deployments for branches and Production deployments from the configured production branch. No Vercel deployment is performed by this change.

## Troubleshooting

- **Function fails immediately:** Check Vercel runtime logs and confirm MEDISYNC_JWT_SECRET is set for that deployment environment.
- **Python dependency import errors:** Confirm the project root is ./, root requirements.txt is present, and the FastAPI preset / Python 3.12 runtime is selected.
- **Frontend build errors:** Confirm the install and build commands above and that Node.js is available in the Vercel build environment.
- **API URL returns the SPA:** Confirm the deployment uses root index.py and root Vercel configuration, not the obsolete frontend-only configuration.
- **Data seems reset or differs between requests:** This is expected with ephemeral, instance-local SQLite. Persistent use requires PostgreSQL support in the application, which is not currently implemented.
