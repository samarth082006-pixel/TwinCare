# Deployment

The frontend and backend deploy separately. The frontend calls the backend at `NEXT_PUBLIC_API_URL`.

## Backend on Render

`render.yaml` at the repository root defines a Python web service:

- root directory `backend`
- build: `pip install -r requirements.txt`
- start: `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
- health check: `/api/health`

Environment variables to set in the Render dashboard:

| Variable | Value |
|---|---|
| `TWINCARE_CORS_ORIGINS` | your Vercel production URL, e.g. `https://twincare.vercel.app` |
| `TWINCARE_CORS_ORIGIN_REGEX` | optional, for preview URLs, e.g. `https://twincare-.*\.vercel\.app` |
| `TWINCARE_DB_PATH` | a path on a persistent disk, e.g. `/var/data/twincare.db` |
| `ANTHROPIC_API_KEY` | optional; enables the narrative layer only |

SQLite needs a persistent disk to keep scenarios, experiments and reports across deploys; the blueprint mounts one at `/var/data`. Without a disk the service still works, but its data resets on each deploy.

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
