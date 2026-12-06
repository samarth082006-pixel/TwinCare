# TWINCARE

**Healthcare Infrastructure Digital Twin and AI-Powered Resilience Intelligence Platform.** A research prototype for the I-SHC hackathon.

**Live app:** https://twincare-samarth25.vercel.app · **API:** https://twincare-api.onrender.com/docs

> The API runs on a free plan that sleeps when idle, so the first visit can take up to a minute to wake it.

TWINCARE models a synthetic healthcare network laid over real Bengaluru neighbourhoods: 8 hospitals, 15 population zones, 20 ambulances and 2 supply depots. You can stress the network with configurable disruptions, watch failures propagate, have seven agents analyse the result, and compare coordination strategies over paired random seeds. Results come with descriptive statistics, confidence intervals and paired tests.

> All data is synthetic. Hospital names, capacities and populations describe no real facility; only the neighbourhood locations are real. TWINCARE is not a clinical or operational decision system and is not clinically validated. No environmental or cost benefit is claimed, because neither is modelled. Every number shown in the UI comes from the simulation engine or the optimiser. Language models never generate numbers, cascades or actions.

## Repository layout

```
twincare/
├── backend/     FastAPI · SimPy · NetworkX · OR-Tools · LangGraph · Pydantic · SQLite
├── frontend/    Next.js (App Router) · TypeScript · Tailwind · Framer Motion · Recharts · Lucide · React Flow
├── tests/       pytest: simulation, optimisation, scenarios, full end-to-end API journey
├── research/    scripted experiment runner for reproducible batch results
├── docs/        methodology, API and deployment notes
└── render.yaml  Render blueprint for the backend
```

## Run locally

Backend (Python 3.11+):

```bash
cd backend
python -m venv .venv
.venv/Scripts/activate          # Windows; use `source .venv/bin/activate` elsewhere
pip install -r requirements.txt
cp .env.example .env            # optional: defaults work for local use
uvicorn app.main:app --port 8000
```

Interactive API docs: http://localhost:8000/docs

Frontend (Node 20+):

```bash
cd frontend
npm install
cp .env.example .env.local      # NEXT_PUBLIC_API_URL=http://localhost:8000
npm run dev                     # or: npm run build && npm start
```

Open http://localhost:3000.

Tests (from the repository root, with the backend virtualenv):

```bash
backend/.venv/Scripts/python -m pytest tests -q      # backend unit, API and end-to-end tests
cd frontend && npm test                             # frontend unit and component tests (Vitest)
cd frontend && npm run test:e2e                     # browser journey (Playwright, uses installed Chrome;
                                                    # needs the backend on :8000 and frontend on :3000)
```

The PostgreSQL repository test runs against a real embedded server when the `pgserver` package is installed (`pip install pgserver`); otherwise it is skipped.

## The map

The Digital Twin draws the synthetic network on a real street map of Bengaluru (MapLibre GL with
OpenFreeMap vector tiles, map data © OpenStreetMap contributors). Hospitals, depots and service
districts are synthetic and are only placed on the real map. Ambulances move along real road routes
between logged dispatch and arrival times. These routes were computed once with the public OSRM
demo server and committed as `frontend/public/geo/routes.json`, so the app makes no routing calls
at runtime. The routes are only for drawing: travel times in the simulation still come from the
synthetic road graph. To rebuild them after changing node positions, run
`python backend/scripts/build_routes.py`, which takes about five minutes at one request per second.

## The research workflow

1. **Emergency Scenarios**: start from a template (Heatwave, Major Accident, Compound Emergency, Operation Blackout and others) or build a compound scenario. Validate it, save it and launch it. Progress streams live over server-sent events.
2. **Digital Twin**: a replay simulator for any recorded run. Press play (or space) and the operations clock runs: hospital rings, zone pressure, depot capacity and closed links change on the hour exactly as the engine recorded them, while every ambulance moves along its logged dispatch, transport and return legs (positions between a leg's logged start and end are interpolated). A timeline shows network status, disruption windows and unmet demand; a live feed lists events as they happen. Zoom, pan, search for any entity, and select a hospital, zone, depot or individual ambulance to see its state, destination and history.
3. **Red / Blue exercise** (in the Emergency Scenarios): run it on a scenario you built, or let the Red Team design an emergency by searching bounded combinations for the most damaging one. The Red Team turns the agents' analysis of the emergency run into a ranked list of problems, each with the number it was measured by. The Blue Team proposes fixes linked to those problems, each bound-checked (out-of-bounds items are rejected, never clipped). You choose which fixes to test; the same emergency re-runs with the same random draws, every problem is re-measured, and both runs replay side by side. Endpoints: `POST /api/exercises`, `POST /api/exercises/red-team`, `POST /api/exercises/{id}/test-fixes`.
4. **Agents** run behind the scenes (a LangGraph graph of Population, Hospital, Supply Chain, Mobility, Red Team, Blue Team and Scientific Evaluator); their records feed the exercise and reports and are not shown as a separate page.
5. **Optimisation**: compares three ways of allocating demand: an independent greedy baseline, a coordinated LP (OR-Tools GLOP) and an equity-aware LP. An independent validator checks every solution, and infeasibility is reported when full coverage is required.
6. **Compare Plans**: runs paired-seed trials, optionally with ablation conditions. Results include mean, median, SD, 95% t-intervals and Wilcoxon signed-rank tests against the baseline.
7. **Reports**: 15-section reports built only from stored records. They can be printed or saved as PDF, exported as CSV or JSON, and they persist across refreshes.

See [docs/methodology.md](docs/methodology.md) for the model, [docs/api.md](docs/api.md) for the endpoints and [docs/deployment.md](docs/deployment.md) for Vercel and Render.

## Weather and disaster alerts

The Overview page shows live alerts for Bengaluru:
- **From the weather forecast** (Open-Meteo, with MET Norway as a fallback): heatwave, heavy rain, strong wind, and flood risk from rain building up over 3 days. These affect the whole city.
- **From GDACS** (the UN/EU Global Disaster Alert and Coordination System): current tropical cyclones within 2,500 km and floods within 500 km. These have a location, so each one shows its straight-line distance to the nearest hospital, and "See all hospitals" lists the distance to every hospital.

Each alert shows its risk over the next 24, 48 or 72 hours in one plain sentence. **Simulate this** turns it into a scenario and opens it as an Emergency Drill. No key is needed. The thresholds and effects are in `backend/app/services/weather.py`. Alerts are TWINCARE's reading of forecasts and GDACS data, not official IMD warnings.

## Configuration and secrets

All configuration comes from environment variables; see `backend/.env.example` and `frontend/.env.example`. Secrets (`DATABASE_URL`, `TWINCARE_LLM_API_KEY`, `ANTHROPIC_API_KEY`, all optional) belong on the backend host only. They are never sent to or read by the frontend, and `.env` files are git-ignored.

**Storage.** SQLite locally; set `DATABASE_URL` to a PostgreSQL connection string in production so data does not depend on the host's ephemeral disk.

**LLM narration.** Optional and supplementary. `TWINCARE_LLM_PROVIDER=openai_compatible` with `TWINCARE_LLM_BASE_URL` and `TWINCARE_LLM_MODEL` uses any open-source model served behind an OpenAI-compatible endpoint (for example Ollama at `http://localhost:11434/v1` with `llama3.1:8b`, or vLLM); `anthropic` uses Claude. Only the four whitelisted decision-record fields are sent, the model has no tools, and its text is stored separately from all numbers and actions. Without a provider, every agent runs deterministically and the platform is fully functional.
