import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp, type AppContext } from '../server/src/app.js';
import { OpenMeteoWeatherProvider } from '../server/src/providers/openMeteoProvider.js';
import { OsrmRouterProvider } from '../server/src/providers/osrmProvider.js';

let cachedCtx: AppContext | null = null;

function getCtx(): AppContext {
  if (!cachedCtx) {
    cachedCtx = createApp({
      dbPath: process.env.RELIEFSWARM_DB_PATH || '/tmp/reliefswarm.db',
      routerProvider: new OsrmRouterProvider(),
      weatherProvider: new OpenMeteoWeatherProvider(),
    });
  }
  return cachedCtx;
}

export default function handler(req: IncomingMessage, res: ServerResponse) {
  const ctx = getCtx();
  return ctx.app(req as never, res as never);
}
