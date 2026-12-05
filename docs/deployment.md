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
| `ANTHROPIC_API_KEY` | optional; enables the narrative layer only. Render prompts for it, and it can be left empty |

Free instances have no persistent disk, so stored scenarios, simulations, experiments and reports reset whenever the service restarts or redeploys. The instance also sleeps after about 15 idle minutes, and the first request afterwards takes around a minute. For persistent data, switch to a paid instance, add a disk mounted at `/var/data`, and set `TWINCARE_DB_PATH=/var/data/twincare.db`.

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
