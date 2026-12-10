# Architectural Decisions (DECISIONS.md)

## 1. Monorepo Layout with Shared Zod Schemas
- **Decision**: Use a single root `package.json` with `shared/`, `server/`, `client/`, and `tests/` directories instead of separate sub-packages.
- **Rationale**: Both frontend and backend import identical Zod schemas and TypeScript interfaces from `@shared/*` without intermediate build steps. `npm install && npm run dev` starts the Express API and Vite frontend concurrently in one command.

## 2. React 18 + `react-leaflet` v4
- **Decision**: Pin React to `^18.3.1` and `react-leaflet` to `^4.2.1`.
- **Rationale**: `react-leaflet` v4 is mature and conflict-free with React 18 and Vite, avoiding peer-dependency issues with newer React 19 release candidates while keeping Leaflet map interactions predictable.

## 3. SQLite Persistence via `better-sqlite3`
- **Decision**: Store all domain entities (`suppliers`, `camps`, `vehicles`, `hazards`, `requests`, `dispatch_plans`, `weather_readings`, `agent_logs`, `settings`) in SQLite using `better-sqlite3` in WAL mode.
- **Rationale**: Synchronous, transactional SQLite operations make stock reservation, mission transitions, and append-only audit logs atomic and zero-config, surviving server reloads and restarts without external databases.

## 4. In-Process Event Bus + Server-Sent Events (SSE)
- **Decision**: Agents communicate asynchronously/synchronously through a typed in-process `EventBus`, and state changes + agent logs are pushed to connected clients via `/api/events` (SSE).
- **Rationale**: SSE is lightweight over standard HTTP, reconnects automatically, and requires no WebSocket upgrade complexity while giving real-time visibility into multi-agent coordination.

## 5. Geometry & Hazard Avoidance Approach
- **Decision**: Compute great-circle distances with Haversine and point-to-segment distance in km using a local tangent-plane (equirectangular) projection centered at the hazard point.
- **Rationale**: Within the <= 100 km hazard radius scale, tangent-plane projection achieves sub-meter accuracy relative to full spherical cross-track formulas while remaining simple, fast, and deterministic for detour waypoint generation.

## 6. Routing Provider Abstraction & OSRM Policy Compliance
- **Decision**: Wrap routing behind an `IRouterProvider` interface (`OsrmRouterProvider` implementation) with a strict 1-request-per-second rate limiter, 10 s AbortController timeout, and single retry on transient failure.
- **Rationale**: Adheres strictly to the OSRM public demo server usage policy, isolates external network dependencies for unit/API/E2E mocking, and makes swapping in a self-hosted OSRM or GraphHopper instance a one-class change.

## 7. Weather Polling & Stale Fallback
- **Decision**: Batch all entity coordinates into a single Open-Meteo `forecast` call (`precipitation,wind_speed_10m,weather_code`), persist last known good readings in SQLite, and mark them `stale: true` with timestamp if Open-Meteo fails or times out.
- **Rationale**: Minimizes external requests, ensures zero simulated fallback values on failure, and keeps operators informed about data freshness.

## 8. Greedy Priority Dispatch with Hard Safety Gate
- **Decision**: Process pending requests ordered by `critical > high > normal` then oldest first, shortlisting up to 3 nearest `(vehicle, supplier)` pairs per request, reserving stock in `proposed`/`approved`/`en_route` plans, and re-validating stock, vehicle status, and hazard intersections at approval time.
- **Rationale**: Predictable, explainable dispatch suitable for human-in-the-loop oversight; greedy per-request assignment avoids NP-hard solver latency while guaranteeing no vehicle double-booking or stock over-allocation.

## 9. Node 22.x Engine Pin & Serverless Compatibility
- **Decision**: Pin `"engines": { "node": "22.x" }` in `package.json`, provide a `vercel.json` + `api/index.ts` serverless adapter using `/tmp/reliefswarm.db`, and refresh state after UI mutations in addition to SSE.
- **Rationale**: `better-sqlite3@11.x` ships prebuilt native binaries for Node 22 LTS and fails native compilation on Node 26. Refreshing state after mutations ensures UI responsiveness even when SSE is disconnected or behind serverless invocations.

