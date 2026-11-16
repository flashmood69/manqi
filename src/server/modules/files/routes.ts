// /api/v1/files (ARCHITECTURE §9, DECISIONS B-47). Every signed-in user may upload a file;
// the record that later attaches it carries the real permission. Downloads are checked per
// file: the uploader while it is not attached, then the viewers of its owner. Files the user
// may not read are reported as not found.

import type { FastifyInstance } from 'fastify';
import { AppError } from '../../../shared/errors.ts';
import { FILE_EXTENSIONS, FILE_MAX_BYTES, FILE_MIME_TYPES } from '../../../shared/files.ts';
import { idParamsSchema } from '../../../shared/schemas/common.ts';
import type { Db } from '../../db/connection.ts';
import type { FileStore } from '../../files/store.ts';
import { authorize } from '../../http/authorize.ts';
import { openFile, uploadFile } from './service.ts';

/**
 * Served files must never run as a page of ManQI's origin: no scripts, no plugins, sandboxed
 * (a PDF opened in the browser's viewer still works).
 */
const FILE_CSP = "default-src 'none'; sandbox";

export async function filesRoutes(
  app: FastifyInstance,
  options: { db: Db; files: FileStore },
): Promise<void> {
  const { db, files } = options;

  // The upload body is the raw file. This parser exists only inside this plugin, so every
  // other route still takes JSON only (ARCHITECTURE §9, CSRF).
  app.addContentTypeParser(
    [...FILE_MIME_TYPES],
    { parseAs: 'buffer', bodyLimit: FILE_MAX_BYTES },
    (_request, body, done) => done(null, body),
  );

  app.put(
    '/files/:id',
    {
      bodyLimit: FILE_MAX_BYTES,
      // Before the body is read: a signed-out client cannot make the server buffer 10 MB.
      onRequest: async (request) => {
        authorize(request, 'files.upload');
      },
    },
    async (request, reply) => {
      const user = authorize(request, 'files.upload');
      const { id } = idParamsSchema.parse(request.params);
      const body = request.body;
      if (body !== undefined && body !== null && !Buffer.isBuffer(body)) {
        throw new AppError(
          'UNSUPPORTED_MEDIA_TYPE',
          'Only JPEG, PNG, WebP and PDF files are accepted, sent with their own Content-Type.',
        );
      }
      const declared = request.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
      const { file, created } = await uploadFile(
        { db, now: request.now, user, files },
        id,
        declared,
        body ?? new Uint8Array(),
      );
      reply.status(created ? 201 : 200);
      return file;
    },
  );

  app.get('/files/:id', async (request, reply) => {
    const user = authorize(request, 'files.view');
    const { id } = idParamsSchema.parse(request.params);
    const { file, content } = await openFile({ db, now: request.now, user, files }, id);
    const disposition = file.mime_type.startsWith('image/') ? 'inline' : 'attachment';
    return reply
      .header('content-type', file.mime_type)
      .header('content-length', file.size_bytes)
      .header(
        'content-disposition',
        `${disposition}; filename="${file.id}.${FILE_EXTENSIONS[file.mime_type]}"`,
      )
      .header('content-security-policy', FILE_CSP)
      .header('cache-control', 'private, max-age=3600')
      .send(content);
  });
}
