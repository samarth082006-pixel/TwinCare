# TWINCARE frontend

Next.js App Router, TypeScript, Tailwind CSS, Framer Motion, Recharts, Lucide and React Flow.

```bash
npm install
cp .env.example .env.local   # NEXT_PUBLIC_API_URL=http://localhost:8000
npm run dev                  # http://localhost:3000
npm run build && npm start   # production build
npm run lint
```

- `app/`: one folder per page (dashboard, digital-twin, scenarios, agents, adversarial-arena, optimisation, experiments, reports, docs, settings, about)
- `components/`: app shell, UI primitives, chart frame, React Flow network graph, decision records
- `lib/`: API client, data hooks (polling and SSE), formatting, shared types

The frontend holds no secrets. It talks to the FastAPI backend at `NEXT_PUBLIC_API_URL`. See `../docs/deployment.md` for Vercel.
