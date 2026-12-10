# Bugs Found and Fixed (`BUGS_FIXED.md`)

1. **Zod Chaining Error on `ZodEffects` (`shared/schemas.ts`)**
   - **Symptom**: Running Vitest threw `TypeError: finiteNumber(...).min is not a function` because `z.coerce.number().refine(Number.isFinite, ...)` wrapped the number schema in `ZodEffects`, stripping `.min()`, `.max()`, `.int()`, `.gt()`, and `.lte()`.
   - **Fix**: Replaced `.refine(Number.isFinite, ...)` with Zod's built-in `.finite(...)` method on `ZodNumber` so numeric constraints chain cleanly.

2. **MonitorAgent Camp Lookup Key Mismatch (`server/src/agents/monitorAgent.ts`)**
   - **Symptom**: `MonitorAgent.evaluatePlansAgainstHazards` initially queried `campById.get(plan.requestId)` instead of resolving the camp through `requestById.get(plan.requestId)?.campId`.
   - **Fix**: Added `requests` parameter to `evaluatePlansAgainstHazards` and resolved `camp` via `requestById`, ensuring active hazards enclosing a destination camp flag `atRisk = true`.

3. **Express 5 `req.params.id` Type Mismatch (`server/src/app.ts`)**
   - **Symptom**: `tsc --noEmit -p tsconfig.server.json` reported 13 TS2345 errors (`string | string[]` not assignable to `string`) under `@types/express@5`.
   - **Fix**: Added a `paramId(req)` helper normalizing `req.params.id` to `string` across all route handlers.

4. **Server ESM Path Alias Resolution (`server/src/**`)**
   - **Symptom**: `tsc -p tsconfig.server.json` failed to resolve `@shared/*` path aliases because Node ESM does not rewrite TypeScript `paths` in compiled output.
   - **Fix**: Replaced `@shared/*` imports in `server/src/**` with relative `.js` imports pointing to `shared/`.

5. **PostCSS `@import` Ordering Warning (`client/src/index.css` & `client/src/main.tsx`)**
   - **Symptom**: Vite production build emitted `[vite:css][postcss] @import must precede all other statements` for `leaflet/dist/leaflet.css` after `@tailwind` directives.
   - **Fix**: Imported `leaflet/dist/leaflet.css` directly in `client/src/main.tsx` and removed `@import` from `client/src/index.css`.

6. **Leaflet Map Markers Intercepting Placement Clicks (`client/src/components/ReliefMap.tsx`)**
   - **Symptom**: In Playwright E2E testing, clicking the map in `+ Hazard` mode near an existing supplier marker opened the supplier popup instead of triggering the map placement modal.
   - **Fix**: Set `interactive={mode === 'inspect'}` on `<Marker>` and `<Circle>` layers so map clicks pass through cleanly during placement modes (`add_supplier`, `add_camp`, `add_vehicle`, `add_hazard`, `move_vehicle`).

7. **API Test Hazard Placement on Supplier Coordinate (`tests/api/api.test.ts`)**
   - **Symptom**: Placing a 3 km test hazard directly on the supplier vertex (`routeCoords[2]`) caused `reroute` to return `409 Blocked` because the supplier itself was inundated.
   - **Fix**: Updated the test to place the hazard on the road segment between supplier and camp (`routeCoords[routeCoords.length - 2]`) so detour routing can safely bypass it.

8. **Vercel Node 26 `better-sqlite3` Build Error & Serverless Routing (`package.json`, `vercel.json`, `api/index.ts`, `server/src/app.ts`)**
   - **Symptom**: Vercel defaulted to Node `v26.15.0`, causing `better-sqlite3@11.10.0` native C++ compilation (`node-gyp`) to fail; additionally, Vercel lacked an `/api` serverless entrypoint, output directory mapping (`dist/client`), and SSE timeout protection.
   - **Fix**: Pinned `"engines": { "node": "22.x" }` in `package.json`, added `vercel.json` + `api/index.ts` (normalizing rewritten `?__path=` URLs and storing SQLite in `/tmp/reliefswarm.db`), closed `/api/events` cleanly after initial state snapshot when `VERCEL=1`, and refreshed UI state after mutations in `client/src/App.tsx`.

9. **Open-Meteo Hourly Timestamp Normalization (`server/src/providers/openMeteoProvider.ts`)**
   - **Symptom**: `parseHourly` relied on string `.replace(':00:00Z', ':00Z')` to normalize Open-Meteo timestamps.
   - **Fix**: Replaced with an explicit `normalizeUtcIso` helper handling `YYYY-MM-DDTHH:mm` and full ISO strings cleanly.

