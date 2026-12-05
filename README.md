# TWINCARE

**Healthcare Infrastructure Digital Twin and AI-Powered Resilience Intelligence Platform.** A research prototype for the I-SHC hackathon.

TWINCARE models a synthetic regional healthcare network: 8 hospitals, 15 population zones, 20 ambulances and 2 supply depots. You can stress the network with configurable disruptions, watch failures propagate, have seven agents analyse the result, and compare coordination strategies over paired random seeds. Results come with descriptive statistics, confidence intervals and paired tests.

> All data is synthetic. TWINCARE is not a clinical or operational decision system and is not clinically validated. No environmental or cost benefit is claimed, because neither is modelled. Every number shown in the UI comes from the simulation engine or the optimiser. Language models never generate numbers, cascades or actions.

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
backend/.venv/Scripts/python -m pytest tests -q
```

## The research workflow

1. **Scenario Laboratory**: start from a template (Heatwave, Compound Emergency, Operation Blackout and others) or build a compound scenario. Validate it, save it and launch it. Progress streams live over server-sent events.
2. **Digital Twin**: scrub through the simulated hours. Select any hospital, zone, depot or ambulance group to see its state, the events that changed it, and the failure-propagation links it took part in.
3. **Agent Command Centre**: the Population, Hospital, Supply Chain and Mobility agents run in parallel, followed by Red Team, Defence and the Scientific Evaluator (a LangGraph state graph). Each agent produces a structured decision record. Defence plans are bound-checked; any out-of-bounds item is rejected, never clipped.
4. **Adversarial Arena**: the Red Team searches bounded candidate attacks and keeps the most damaging one. You approve the Defence plan before it runs on the same seed, then compare the attack and defended runs.
5. **Optimisation**: compares three ways of allocating demand: an independent greedy baseline, a coordinated LP (OR-Tools GLOP) and an equity-aware LP. An independent validator checks every solution, and infeasibility is reported when full coverage is required.
6. **Experiment Studio**: runs paired-seed trials, optionally with ablation conditions. Results include mean, median, SD, 95% t-intervals and Wilcoxon signed-rank tests against the baseline.
7. **Resilience Reports**: 15-section reports built only from stored records. They can be printed or saved as PDF, exported as CSV or JSON, and they persist across refreshes.

See [docs/methodology.md](docs/methodology.md) for the model, [docs/api.md](docs/api.md) for the endpoints and [docs/deployment.md](docs/deployment.md) for Vercel and Render.

## Configuration and secrets

All configuration comes from environment variables; see `backend/.env.example` and `frontend/.env.example`. The only secret is the optional `ANTHROPIC_API_KEY`. It belongs on the backend host only. It is never sent to or read by the frontend, and `.env` files are git-ignored. Without the key, every agent runs deterministically and the platform is fully functional.
