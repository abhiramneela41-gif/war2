# ReliefSwarm

**AI-Assisted Emergency Response & Supply-Chain Coordination Platform**

ReliefSwarm coordinates disaster relief deliveries across damaged road networks using specialized cooperating agents, live weather risk monitoring (Open-Meteo), real road routing with hazard avoidance (OSRM), SQLite persistence, and a strict human-in-the-loop approval gate.

---

## Problem Statement

During floods, landslides, or major supply disruptions, delivering essential supplies (water, food, medicine, blankets) is difficult because road segments wash out, weather conditions shift rapidly, regional warehouse stock is limited, and vehicle fleets are constrained. Manual coordination across spreadsheets and phone calls introduces costly delays and risks sending vehicles into active hazard zones.

## Target Users

1. **Emergency Operations Dispatcher (Primary)**: Reviews weather risks, runs dispatch planning, inspects safe/detoured routes, and approves or overrides missions.
2. **Relief Camp Coordinator**: Raises prioritized supply requests (`critical`, `high`, `normal`) for shelter camps.
3. **Warehouse / Supplier Manager**: Maintains live stock levels across regional depots.
4. **Driver / Fleet Lead**: Carries out approved missions, reports manual vehicle positions, and confirms deliveries.

---

## Multi-Agent Architecture

Agents run as independent TypeScript modules communicating over an in-process typed `AgentEventBus`, persisting every decision to an append-only SQLite `agent_logs` table, and streaming updates to the UI via Server-Sent Events (`/api/events`).

```mermaid
flowchart LR
  UI["React + Leaflet UI (SSE)"] -->|REST + Zod| API["Express API + SQLite"]
  API --> Bus["In-Process AgentEventBus"]
  Bus --> WA["Weather Agent"]
  Bus --> IA["Inventory Agent"]
  Bus --> RA["Routing Agent"]
  Bus --> DA["Dispatch Agent"]
  Bus --> MA["Monitor Agent"]
  Bus --> Gate["Approval Gate"]
  WA -->|"Batch forecast"| OM["Open-Meteo API"]
  RA -->|"<=1 req/s"| OSRM["OSRM Router"]
  Bus -->|"Append-only audit"| Logs[("agent_logs")]
```

### Agent Responsibilities

1. **Weather Agent** (`server/src/agents/weatherAgent.ts`): Polls Open-Meteo on a 5-minute schedule and on demand for all suppliers, camps, and vehicles in a single batched API call (`current`, 72-hour `hourly` forecast, and 7-day `daily` climate). Classifies live risk (`low`, `elevated`, `high`), computes 7-day climate summaries (temperature, humidity, wind gusts, cumulative rain), and scans the next 72 hours for **pre-disaster early warnings** (flood/deluge, thunderstorm, cyclonic wind gusts, extreme heat) with lead-time countdowns. **Never creates hazards automatically** — it only suggests hazards for human confirmation (`Mark hazard here` / `Mark preventive hazard`). Retains last known good readings marked `stale` on API failure.
2. **Inventory Agent** (`server/src/agents/inventoryAgent.ts`): Locates suppliers holding the requested item, excludes suppliers inside active hazard zones, subtracts stock reserved by `proposed`, `approved`, and `en_route` plans, and supports partial fulfilment across multiple suppliers.
3. **Routing Agent** (`server/src/agents/routingAgent.ts`): Requests road geometry via `IRouterProvider` (`OsrmRouterProvider` behind a 1 req/s rate limiter), tests segments against active hazard circles using point-to-segment distance, and attempts perpendicular detour waypoints on both sides of the hazard for up to 3 rounds. Returns `blocked` with a clear reason if no safe route exists.
4. **Dispatch Agent** (`server/src/agents/dispatchAgent.ts`): Processes open requests by priority (`critical > high > normal`, then oldest first). Holds requests whose destination camp is inside an active hazard. For each request, shortlists the 3 nearest `(vehicle, supplier)` pairs, routes them, scores by lowest shortfall then lowest ETA, reserves stock, and assigns at most one active plan per vehicle.
5. **Monitor Agent** (`server/src/agents/monitorAgent.ts`): Subscribes to `hazard:created` and `hazard:updated` events, re-checks every `proposed`, `approved`, and `en_route` route against active hazards, flags intersecting routes (`atRisk = true`), and enables one-click **Reroute**.
6. **Human-in-the-Loop Approval Gate** (`server/src/agents/approvalGate.ts`): Requires explicit human **Approve** by default. An **Autonomous mode** toggle auto-approves only plans that pass every safety check. Re-validates stock, vehicle idle status, and route-vs-hazards at approval time.

---

## Setup & Running

**Prerequisites**: Node.js 20+ and npm 10+. No paid API keys required.

```bash
npm install
npm run dev
```

- Frontend (Vite): `http://localhost:5173`
- Backend API & SSE: `http://localhost:3001`
- SQLite database file: `./data/reliefswarm.db` (auto-created on startup)

### Running Tests

```bash
# Unit & API tests (Vitest, mocked external APIs)
npm test

# TypeScript typecheck & production build
npm run typecheck
npm run build

# End-to-end happy path (Playwright)
npm run test:e2e
```

---

## Usage Walkthrough

1. **Load sample scenario**: Click **Load sample scenario** in the header (explicitly tagged `SAMPLE DATA ACTIVE`). Or add your own suppliers, camps, vehicles, and hazards by clicking the map toolbar (`+ Supplier`, `+ Camp`, `+ Vehicle`, `+ Hazard`).
2. **Weather agent**: Open the **Weather** tab and click **Refresh Weather** to fetch live Open-Meteo conditions. High-risk sites show a **Mark hazard here** button for human confirmation.
3. **Plan dispatch**: Open the **Dispatch** tab and click **Plan Dispatch**. Inspect proposed routes on the map with **Show route**, including distance, ETA, detours, and any shortfall.
4. **Approve**: Click **Approve** (or enable **Autonomous mode** for safe auto-approval), then click **En route**.
5. **Mark delivered**: Click **Mark delivered** once the vehicle reaches the camp. Stock is deducted, the request updates to `delivered` (or `partial`), and the vehicle returns to `idle` at the camp's coordinates.

---

## API Reference

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Health check |
| `GET` | `/api/state` | Full persisted state snapshot |
| `GET` | `/api/events` | Server-Sent Events stream (`state`, `log`) |
| `GET` | `/api/export` | Download full state as JSON |
| `POST` | `/api/suppliers` | Create supplier (Zod validated) |
| `PATCH` | `/api/suppliers/:id/stock` | Update supplier stock counts |
| `DELETE` | `/api/suppliers/:id` | Delete supplier (409 if in active plan) |
| `POST` | `/api/camps` | Create relief camp |
| `DELETE` | `/api/camps/:id` | Delete camp (409 if open requests exist) |
| `POST` | `/api/vehicles` | Create vehicle |
| `PATCH` | `/api/vehicles/:id/position` | Manual vehicle position update (no live GPS) |
| `DELETE` | `/api/vehicles/:id` | Delete vehicle (409 if on active mission) |
| `POST` | `/api/hazards` | Create hazard zone + trigger Monitor Agent |
| `PATCH` | `/api/hazards/:id` | Activate or clear hazard + trigger Monitor Agent |
| `DELETE` | `/api/hazards/:id` | Delete hazard zone |
| `POST` | `/api/requests` | Create relief supply request |
| `POST` | `/api/weather/refresh` | Poll Open-Meteo for live climate, 72h early warnings, and site risk |
| `POST` | `/api/alerts/:id/ack` | Acknowledge a pre-disaster early warning alert |
| `POST` | `/api/dispatch/plan` | Run Dispatch Agent (409 if already running) |
| `POST` | `/api/plans/:id/approve` | Re-validate safety & approve proposed plan |
| `POST` | `/api/plans/:id/reject` | Reject/cancel plan and release resources |
| `POST` | `/api/plans/:id/en-route` | Transition approved plan to en route |
| `POST` | `/api/plans/:id/deliver` | Complete delivery, deduct stock, free vehicle |
| `POST` | `/api/plans/:id/reroute` | Recalculate safe detour around active hazards |
| `PATCH` | `/api/settings` | Toggle `autonomousMode` |
| `POST` | `/api/sample/load` | Explicitly load labelled sample scenario |
| `POST` | `/api/reset` | Clear all domain data |

---

## Known Limitations

- **Hazards are user-defined circles**: Hazard zones are modeled as circular geofences (center + radius up to 100 km) rather than arbitrary road-polygon closures.
- **Vehicle positions are manual**: ReliefSwarm does not simulate or ingest live GPS telemetry; fleet positions are updated manually by operators or upon confirmed delivery.
- **OSRM demo server is not for production**: The public `router.project-osrm.org` endpoint is rate-limited to 1 request/second for non-commercial use. Production deployments should swap `OsrmRouterProvider` behind `IRouterProvider` for a self-hosted OSRM instance.
- **Planning is greedy rather than globally optimal**: Requests are planned sequentially by priority and oldest-first using a 3-pair shortlist, rather than solving a global multi-vehicle routing optimization problem (VRP).

---

## Attribution

- Map tiles &copy; [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors
- Routing via [OSRM](https://project-osrm.org/)
- Weather data via [Open-Meteo](https://open-meteo.com/)
