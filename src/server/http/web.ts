// Serves the built SPA from dist/web (ARCHITECTURE §3.4).
// - /assets/* are content-hashed by Vite: cached for a year.
// - Any other page request (GET/HEAD, accepts HTML, not /api or /health) gets index.html, so
//   client-side routes such as /work-orders/123 survive a reload. index.html is never cached.

import { existsSync } from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const IMMUTABLE = 'public, max-age=31536000, immutable';
const NO_CACHE = 'no-cache';

export function isPageRequest(request: FastifyRequest): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;
  const { pathname } = new URL(request.url, 'http://localhost');
  if (pathname === '/api' || pathname.startsWith('/api/')) return false;
  if (pathname === '/health' || pathname.startsWith('/health/')) return false;
  return (request.headers.accept ?? '').includes('text/html');
}

export type WebApp = {
  /** False when dist/web has not been built. */
  built: boolean;
  sendIndex: (reply: FastifyReply) => FastifyReply;
};

export function registerWebApp(app: FastifyInstance, webDir: string): WebApp {
  const built = existsSync(path.join(webDir, 'index.html'));
  if (built) {
    void app.register(fastifyStatic, {
      root: webDir,
      index: ['index.html'],
      cacheControl: false,
      setHeaders: (reply, filePath) => {
        const relative = path.relative(webDir, filePath).split(path.sep).join('/');
        reply.header('cache-control', relative.startsWith('assets/') ? IMMUTABLE : NO_CACHE);
      },
    });
  }
  return {
    built,
    sendIndex: (reply) => reply.header('cache-control', NO_CACHE).sendFile('index.html'),
  };
}
