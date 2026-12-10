# ReliefSwarm — Judge Pitch & 2-Minute Demo Script

## Short Pitch
- **Problem**: During floods and disasters, relief coordinators juggle damaged roads, shifting weather, fragmented warehouse stock, and scarce vehicles manually—leading to stalled convoys and delayed aid.
- **Solution**: **ReliefSwarm** is a truthful, human-in-the-loop multi-agent logistics platform that pairs live Open-Meteo weather telemetry and OSRM road routing with specialized cooperating agents (Weather, Inventory, Routing, Dispatch, Monitor, and Approval Gate) on a live interactive map.
- **Innovation**: Instead of black-box automation or fabricated telemetry, every agent logs its reasoning to an append-only audit trail, Routing Agent dynamically computes multi-round detours around circular hazard zones, Monitor Agent flags in-progress missions when new hazards appear, and Approval Gate re-validates safety invariants at approval time.
- **Impact**: Cuts dispatch planning from error-prone manual guesswork to seconds while preserving operator accountability, zero stock over-allocation, and zero unsafe routing.

---

## 2-Minute Demo Script

- **0:00 – 0:20 | Problem & Truthfulness Principle**
  - Open `http://localhost:5173`. Show the clean empty state, KPI strip, and attribution footer.
  - Explain: *"ReliefSwarm never fabricates GPS, stock, or weather. We start empty, and operators either click the map to add real assets or click **Load sample scenario**."*
  - Click **Load sample scenario** -> point out the `SAMPLE DATA ACTIVE` badge and the 3 depots, 3 camps, 3 vehicles, and 3 prioritized requests on the map.

- **0:20 – 0:45 | Live Weather Agent (Open-Meteo)**
  - Click the **Weather** tab -> click **Refresh Weather**.
  - Point out live rainfall, wind speed, and WMO codes fetched in a single batched Open-Meteo call.
  - Highlight that the Weather Agent *only suggests* hazards—humans confirm via **Mark hazard here**.

- **0:45 – 1:15 | Hazard Avoidance & Dispatch Planning**
  - Click **+ Hazard** on the map toolbar, click a road corridor between Aluva and Perumbavoor, name it `Periyar Bridge Flood` (radius `3 km`), and save.
  - Switch to **Dispatch** tab -> click **Plan Dispatch**.
  - Click **Show route** on the critical water request: highlight the distance, ETA, detour count around the hazard circle, and the **Agent Log** tab showing `RoutingAgent` and `DispatchAgent` decisions streamed via SSE.

- **1:15 – 1:45 | Monitor Agent & Human-in-the-Loop Gate**
  - Click **Approve** -> **En route**.
  - Show how adding a new hazard on an active route triggers **MonitorAgent** (`Routes at Risk` KPI increments to `1`, plan highlights amber with **Reroute**). Click **Reroute** to clear the risk.
  - Click **Mark delivered** -> show `Requests Done` KPI increment, stock deducted, and vehicle returned to `idle` at the camp.

- **1:45 – 2:00 | Export, Persistence & Wrap-Up**
  - Mention SQLite persistence across reloads, **Export JSON**, and **Autonomous mode** (which still enforces the safety gate). Close with the pitch impact summary.
