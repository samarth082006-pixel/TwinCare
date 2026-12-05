# API

Base path `/api`. Interactive OpenAPI docs are served at `/docs` on the backend. Every error has the shape `{"error": {"code", "message", "details"}}`. Long-running work returns `202` with an id; its progress streams as server-sent events, closing with an `end` event.

| Area | Endpoints |
|---|---|
| Health | `GET /health` |
| Network | `GET /network?view=current\|initial&simulation_id=&hour=` · `GET /network/hospitals\|zones\|ambulances\|depots` · `POST /network/reset` · `GET /overview` |
| Scenarios | `GET /scenarios/templates` · `GET/POST /scenarios` · `GET/PUT/DELETE /scenarios/{id}` (`?include_runs=true` also deletes its runs, exercises, experiments and reports) · `POST /scenarios/{id}/validate` |
| Simulations | `POST /simulations/run` (202) · `GET /simulations` · `GET /simulations/{id}` · `/state` · `/series` · `/playback` (every hourly frame, ambulance legs, event feed; gzip) · `/events?offset&limit&types&entity&system_only` · `/propagation` · `/stream` (SSE) · `POST /simulations/{id}/reset` · `POST /simulations/{id}/activate` |
| Jobs | `GET /jobs/{id}` · `GET /jobs/{id}/stream` (SSE) |
| AI (read-only) | `GET /ai/agents` (roster and LLM provider) · `GET /ai/decisions?limit=&agent_id=&simulation_id=` |
| Exercises (Red / Blue) | `POST /exercises` (202, `{scenario_id}`) · `GET /exercises` · `GET /exercises/{id}` · `POST /exercises/red-team` · `POST /exercises/{id}/test-fixes` |
| Optimisation | `POST /optimisation/run` · `GET /optimisation` · `GET /optimisation/{id}` |
| Experiments | `POST /experiments/run` (202) · `GET /experiments` · `GET /experiments/{id}` · `GET /experiments/{id}/results` |
| Intelligence | `GET /intelligence/threats?scope=region\|all&category=&include_ended=` · `GET /intelligence/threats/{id}` · `POST /intelligence/refresh` · `GET /intelligence/sources` · `GET /intelligence/environment` · `GET /intelligence/forecast?horizon=6\|12\|24\|48\|72` · `GET /intelligence/summary` |
| Simulated disruptions | `POST /intelligence/simulated-threats` (`{subtype, targets, severity, starts_in_hours, duration_hours, note}`) · `DELETE /intelligence/simulated-threats/{id}` |
| Geography | `GET /intelligence/geo/nearest?lat=&lon=&kind=hospital\|ambulance\|depot&limit=&road=` · `GET /intelligence/geo/route?from=&to=` · `GET /intelligence/geo/network` · `GET /intelligence/geo/facilities` |
| Proposals | `POST /intelligence/proposals` (`{threat_ids, horizon_hours}`; 422 `nothing_to_simulate`) · `GET /intelligence/proposals?status=` · `GET /intelligence/proposals/{id}` · `POST .../{id}/approve` (creates the Scenario; 409 if already decided) · `POST .../{id}/reject` |
| Reports | `POST /reports` · `GET /reports` · `GET /reports/{id}` · `GET /reports/{id}/export?format=csv\|json` |

Example:

```bash
curl -X POST localhost:8000/api/simulations/run \
  -H 'Content-Type: application/json' \
  -d '{"scenario_id": "<id>", "strategy": "coordinated", "random_seed": 42}'
```

The intelligence endpoints, formulas and providers are described in [intelligence.md](intelligence.md).
