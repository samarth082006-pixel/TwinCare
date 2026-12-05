# API

Base path `/api`. Interactive OpenAPI docs are served at `/docs` on the backend. Every error has the shape `{"error": {"code", "message", "details"}}`. Long-running work returns `202` with an id; its progress streams as server-sent events, closing with an `end` event.

| Area | Endpoints |
|---|---|
| Health | `GET /health` |
| Network | `GET /network?view=current\|initial&simulation_id=&hour=` · `GET /network/hospitals\|zones\|ambulances\|depots` · `POST /network/reset` · `GET /overview` |
| Scenarios | `GET /scenarios/templates` · `GET/POST /scenarios` · `GET/PUT/DELETE /scenarios/{id}` (`?include_runs=true` also deletes its runs, exercises, experiments and reports) · `POST /scenarios/{id}/validate` |
| Simulations | `POST /simulations/run` (202) · `GET /simulations` · `GET /simulations/{id}` · `/state` · `/series` · `/playback` (every hourly frame, ambulance legs, event feed; gzip) · `/events?offset&limit&types&entity&system_only` · `/propagation` · `/stream` (SSE) · `POST /simulations/{id}/reset` · `POST /simulations/{id}/activate` |
| Jobs | `GET /jobs/{id}` · `GET /jobs/{id}/stream` (SSE) |
| Agents | `GET /agents` · `GET /agents/activity?simulation_id=` · `POST /agents/analyse` · `GET /agents/decisions/{id}` |
| Arena | `POST /arena/red-team` (202, job) · `POST /arena/runs` (202) · `GET /arena/runs` · `GET /arena/runs/{id}` · `POST /arena/runs/{id}/execute` (202, requires `awaiting_approval`) |
| Optimisation | `POST /optimisation/run` · `GET /optimisation` · `GET /optimisation/{id}` |
| Experiments | `POST /experiments/run` (202) · `GET /experiments` · `GET /experiments/{id}` · `GET /experiments/{id}/results` |
| Reports | `POST /reports` · `GET /reports` · `GET /reports/{id}` · `GET /reports/{id}/export?format=csv\|json` |

Example:

```bash
curl -X POST localhost:8000/api/simulations/run \
  -H 'Content-Type: application/json' \
  -d '{"scenario_id": "<id>", "strategy": "coordinated", "random_seed": 42}'
```
