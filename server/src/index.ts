import path from 'node:path';
import express from 'express';
import { createApp } from './app.js';
import { OpenMeteoWeatherProvider } from './providers/openMeteoProvider.js';
import { OsrmRouterProvider } from './providers/osrmProvider.js';
import { MockRouterProvider, MockWeatherProvider } from './providers/mockProviders.js';

const PORT = Number(process.env.PORT || 3001);
const DB_PATH = process.env.RELIEFSWARM_DB_PATH || './data/reliefswarm.db';
const USE_MOCK_EXTERNAL = process.env.RELIEFSWARM_MOCK_EXTERNAL === '1';

const routerProvider = USE_MOCK_EXTERNAL ? new MockRouterProvider() : new OsrmRouterProvider();
const weatherProvider = USE_MOCK_EXTERNAL
  ? new MockWeatherProvider()
  : new OpenMeteoWeatherProvider();

const ctx = createApp({
  dbPath: DB_PATH,
  routerProvider,
  weatherProvider,
});

// Serve built client in production mode
if (process.env.NODE_ENV === 'production') {
  const clientDist = path.resolve(process.cwd(), 'dist/client');
  ctx.app.use(express.static(clientDist));
  ctx.app.get('*', (_req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

ctx.startWeatherPolling(300_000);

const server = ctx.app.listen(PORT, () => {
  console.log(
    `[ReliefSwarm API] listening on http://localhost:${PORT} (DB: ${DB_PATH}, external: ${
      USE_MOCK_EXTERNAL ? 'TEST_MOCK' : 'LIVE_OPEN_METEO_AND_OSRM'
    })`,
  );
});

const shutdown = () => {
  ctx.close();
  server.closeAllConnections?.();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown);
