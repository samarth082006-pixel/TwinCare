# Deployment

The frontend and backend deploy separately. The frontend calls the backend at `NEXT_PUBLIC_API_URL`.

## Backend on Render

`render.yaml` at the repository root defines a Python web service:

- root directory `backend`
- build: `pip install -r requirements.txt`
- start: `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
- health check: `/api/health`

The blueprint targets Render's **free** instance. Environment variables:

| Variable | Value |
|---|---|
| `TWINCARE_CORS_ORIGINS` | `http://localhost:3000` (add a custom domain here if you use one) |
| `TWINCARE_CORS_ORIGIN_REGEX` | `https://twincare[a-z0-9-]*\.vercel\.app` (preset; covers the Vercel production and preview URLs) |
| `TWINCARE_DB_PATH` | `./data/twincare.db` |
| `DATABASE_URL` | optional PostgreSQL URL; when set, all data is stored there instead of the SQLite file |
| `TWINCARE_LOG_FORMAT` | `json` (one structured line per request) |
| `TWINCARE_DEMO_ON_START` | `true` (default): when the database has no finished runs, run one Heatwave demo mission in the background at startup, so the Digital Twin and Overview are never empty after a host wipes its disk |
| `TWINCARE_LLM_PROVIDER` | `auto`; or `openai_compatible`, `anthropic`, `none` |
| `TWINCARE_LLM_BASE_URL`, `TWINCARE_LLM_MODEL`, `TWINCARE_LLM_API_KEY` | optional open-source model endpoint (OpenAI-compatible), e.g. a hosted vLLM or Ollama server |
| `ANTHROPIC_API_KEY` | optional alternative provider. All LLM settings can be left empty: the narrative layer is supplementary |

Free instances have no persistent disk. Without `DATABASE_URL`, stored scenarios, simulations, experiments and reports live in a SQLite file that resets whenever the service restarts or redeploys. For persistent production data, create a PostgreSQL database (Render Postgres, Neon, Supabase or any other) and set `DATABASE_URL` to its connection string; the same document schema is created on first start, and a dropped idle connection is re-established automatically. (Alternatively, a paid instance with a disk at `/var/data` and `TWINCARE_DB_PATH=/var/data/twincare.db` also works.) The free instance also sleeps after about 15 idle minutes, and the first request afterwards takes around a minute.

Background jobs (simulations, experiments, Red Team search) run in a thread pool inside the web process. Run a single instance; jobs interrupted by a restart are marked failed on startup.

## Frontend on Vercel

Import the repository and set:

- Root directory: `frontend`
- Framework preset: Next.js
- Environment variable `NEXT_PUBLIC_API_URL`: the Render service URL, e.g. `https://twincare-api.onrender.com` (no trailing slash)

`NEXT_PUBLIC_API_URL` is embedded at build time, so redeploy after changing it. It is a public URL, not a secret. No API keys are used by the frontend.

## Checklist

1. Deploy the backend and open `https://<backend>/api/health`. It should report `"status": "ok"`.
2. Set `NEXT_PUBLIC_API_URL` on Vercel and deploy the frontend.
3. Add the Vercel URL to `TWINCARE_CORS_ORIGINS` on Render and redeploy the backend.
4. Open the site. The top bar should show "Backend connected".
