// POST /api/v1/ingest (PRD IOT-02, IOT-08; docs/contracts/iot.md §2; DECISIONS B-87, B-90).
// Devices authenticate with an API key, not a session: this is the one /api route that does
// not call authorize() (ARCHITECTURE §9, "device authorization is checked by the ingest code").
//
// Checked before the body is read, in this order: a session cookie (403: a browser must never
// ingest), the key (401), the key's rate (429). Then Fastify reads the body (415, 413, 400),
// the shape is validated (400) and every reading is checked by ingest().

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { DEFAULT_IOT_SETTINGS, MAX_PAYLOAD_BYTES } from '../../../shared/domain/ingest.ts';
import { AppError } from '../../../shared/errors.ts';
import { ingestBodySchema } from '../../../shared/schemas/ingest.ts';
import type { Db } from '../../db/connection.ts';
import { readSessionCookie } from '../../http/auth.ts';
import { ingest } from '../../ingest/ingest.ts';
import type { IngestRuntime } from '../../ingest/runtime.ts';
import { type AuthenticatedKey, authenticateApiKey } from '../api-keys/service.ts';

export async function ingestRoutes(
  app: FastifyInstance,
  options: { db: Db; runtime: IngestRuntime },
): Promise<void> {
  const { db, runtime } = options;
  const settings = DEFAULT_IOT_SETTINGS;
  const keys = new WeakMap<FastifyRequest, AuthenticatedKey>();

  app.post(
    '/ingest',
    {
      bodyLimit: MAX_PAYLOAD_BYTES,
      onRequest: async (request, reply) => {
        if (readSessionCookie(app, request) !== null) {
          throw new AppError('FORBIDDEN', 'Ingestion takes an API key, not a session.');
        }
        const header = request.headers.authorization ?? '';
        const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
        const key = token ? await authenticateApiKey({ db, now: request.now }, token) : null;
        if (!key) throw new AppError('UNAUTHENTICATED', 'A valid API key is required.');
        if (!runtime.take(key.id, request.now, settings.ingest_rate_per_s)) {
          runtime.refuse(key.id, request.now, {
            channel: 'rest',
            code: 'RATE_LIMITED',
            asset: null,
            sensor: null,
            at: null,
            topic: null,
          });
          reply.header('retry-after', '1');
          throw new AppError('RATE_LIMITED', 'Too many requests for this API key.');
        }
        keys.set(request, key);
      },
    },
    async (request) => {
      const key = keys.get(request) as AuthenticatedKey;
      const sets = ingestBodySchema.parse(request.body);
      const result = await ingest(
        { db, now: request.now, settings },
        { site_ids: key.site_ids },
        sets,
      );
      runtime.record(key.id, request.now, 'rest', result);
      // Counts and the key's public prefix only: never values or the key (ARCHITECTURE §9).
      request.log.info(
        {
          api_key: key.prefix,
          accepted: result.accepted,
          duplicates: result.duplicates,
          rejected: result.rejected.length,
        },
        'ingest',
      );
      return result;
    },
  );
}
