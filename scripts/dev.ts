// `npm run dev`: the ManQI server (restarted on change) plus the Vite dev server on :5173,
// which serves the SPA with hot reload and forwards /api and /health to the server.
// Needs PostgreSQL: `docker compose up -d postgres`.

import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
// Both processes (and vite.config.ts, for the proxy port) see the same settings.
if (existsSync(path.join(root, '.env'))) process.loadEnvFile(path.join(root, '.env'));

const children: ChildProcess[] = [
  spawn(process.execPath, ['--watch', 'src/server/main.ts'], { cwd: root, stdio: 'inherit' }),
  spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js')], {
    cwd: root,
    stdio: 'inherit',
  }),
];

let stopping = false;
function stopAll(exitCode: number): void {
  if (stopping) return;
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill();
  process.exitCode = exitCode;
}

// If either process ends, stop the other one too.
for (const child of children) child.on('exit', (code) => stopAll(code ?? 1));
process.on('SIGINT', () => stopAll(0));
process.on('SIGTERM', () => stopAll(0));
