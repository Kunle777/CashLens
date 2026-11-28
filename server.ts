import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { createApiApp } from './src/server/app.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function readCliFlag(flagName: string): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === `--${flagName}` && args[i + 1] && !args[i + 1].startsWith('--')) {
      return args[i + 1];
    }
    if (arg.startsWith(`--${flagName}=`)) {
      return arg.slice(`--${flagName}=`.length);
    }
  }
  return undefined;
}

const rawPort = readCliFlag('port') || process.env.npm_config_port || process.env.PORT;
const parsedPort = Number(rawPort);
const PORT = Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : 3000;
const HOST = readCliFlag('host') || '0.0.0.0';

async function startServer() {
  const app = createApiApp();
  const httpServer = http.createServer(app);

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vitePromise = import('vite').then(({ createServer: createViteServer }) =>
      createViteServer({
        server: {
          middlewareMode: true,
          hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
        },
        appType: 'spa',
      })
    );

    vitePromise.catch((err) => {
      console.error(
        'Failed to initialize Vite dev middleware:',
        err instanceof Error ? err.message : 'Unexpected Vite startup error'
      );
      process.exit(1);
    });

    app.use(async (req, res, next) => {
      try {
        const vite = await vitePromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      if (req.path === '/api' || req.path.startsWith('/api/')) {
        res.status(404).json({
          ok: false,
          error: 'API endpoint not found.',
          code: 'API_NOT_FOUND',
        });
        return;
      }
      if (req.path.startsWith('/assets/')) {
        res.status(404).type('text/plain').send('Asset not found.');
        return;
      }
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  httpServer.listen(PORT, HOST, () => {
    console.log(`CashLens AI server listening on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error(
    'Failed to start CashLens AI server:',
    err instanceof Error ? err.message : 'Unexpected startup error'
  );
  process.exit(1);
});
