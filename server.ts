import 'dotenv/config';
import type Database from 'better-sqlite3';
import express, { type Express, type Request } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createApiRouter, type ApiRouterOptions } from './server/api/router.js';
import { getDb } from './server/database/db.js';
import { seedDatabaseIfEmpty } from './server/database/seed.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createExpressApp(injectedDb?: Database.Database, routerOptions?: ApiRouterOptions): Express {
  const db = injectedDb ?? getDb();
  seedDatabaseIfEmpty(db);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Capture rawBody for cryptographic webhook signature verification
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    })
  );
  app.use(
    express.urlencoded({
      extended: true,
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    })
  );

  // Mount ORDER DESK backend API
  app.use('/api', createApiRouter(db, routerOptions));

  return app;
}

async function startServer(): Promise<void> {
  const port = Number(process.env.PORT || 3000);
  const app = createExpressApp();

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, allowedHosts: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`ORDER DESK server listening on http://0.0.0.0:${port} (${isProd ? 'production' : 'development'})`);
  });
}

// Start HTTP server when invoked directly (not when imported by Vitest)
const isDirectExecution =
  process.argv[1] &&
  (path.resolve(process.argv[1]) === __filename || process.argv[1].endsWith('server.ts'));

if (isDirectExecution && !process.env.VITEST) {
  startServer().catch((err) => {
    console.error('Fatal server startup error:', err);
    process.exit(1);
  });
}
