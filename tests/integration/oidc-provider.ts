// A minimal OpenID Connect provider for the SSO tests (M15, DECISIONS B-103): discovery, JWKS,
// authorization and token endpoints, RS256-signed ID tokens. node:http and node:crypto only; no
// dependency. It listens on 127.0.0.1 (plain http is allowed for loopback issuers, B-103
// point 11).
//
//   const idp = await startMockProvider();
//   idp.user = { sub: 'abc', email: 'ana@example.test', email_verified: true };
//   idp.tamper = { expired: true };      // the next ID token is expired
//   await idp.close();
//
// The authorization endpoint signs in `idp.user` at once (no login form) and redirects to the
// client's redirect URI with a one-time code, as a real provider does after its login page.

import {
  createHash,
  createSign,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
} from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export const CLIENT_ID = 'manqi-test';
export const CLIENT_SECRET = 'test-client-secret-not-real';

export type MockUser = {
  sub: string;
  email?: unknown;
  email_verified?: unknown;
  name?: string;
};

/** Ways to spoil the next ID tokens (cleared with `idp.tamper = {}`). */
export type Tamper = {
  /** Signed with a key that is not in the JWKS. */
  badSignature?: boolean;
  issuer?: string;
  audience?: string;
  /** `exp` an hour ago. */
  expired?: boolean;
  /** Replaces the nonce the client sent. */
  nonce?: string;
};

type Grant = {
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  nonce: string | undefined;
  user: MockUser;
};

export type MockProvider = {
  issuer: string;
  user: MockUser;
  tamper: Tamper;
  /** Client authentication the token endpoint requires: the secret, or none (public client). */
  clientSecret: string | null;
  /** Requests received, by path (`/token`, `/authorize`, …). */
  hits: Map<string, number>;
  /** The parameters of the last authorization request. */
  lastAuthorize: URLSearchParams | null;
  close: () => Promise<void>;
};

function b64url(value: Buffer | string): string {
  return Buffer.from(value).toString('base64url');
}

function signJwt(payload: Record<string, unknown>, key: KeyObject, kid: string): string {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }));
  const body = b64url(JSON.stringify(payload));
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${body}`);
  return `${header}.${body}.${b64url(signer.sign(key))}`;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

export async function startMockProvider(): Promise<MockProvider> {
  const signing = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rogue = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = 'test-key-1';
  const jwk = { ...signing.publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' };
  const grants = new Map<string, Grant>();

  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const issuer = `http://127.0.0.1:${port}`;

  const idp: MockProvider = {
    issuer,
    user: { sub: 'sub-default', email: 'user@example.test', email_verified: true },
    tamper: {},
    clientSecret: CLIENT_SECRET,
    hits: new Map(),
    lastAuthorize: null,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };

  server.on('request', (req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', issuer);
      idp.hits.set(url.pathname, (idp.hits.get(url.pathname) ?? 0) + 1);

      if (req.method === 'GET' && url.pathname === '/.well-known/openid-configuration') {
        return json(res, 200, {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
          scopes_supported: ['openid', 'email', 'profile'],
        });
      }

      if (req.method === 'GET' && url.pathname === '/jwks') {
        return json(res, 200, { keys: [jwk] });
      }

      if (req.method === 'GET' && url.pathname === '/authorize') {
        const p = url.searchParams;
        idp.lastAuthorize = p;
        const redirectUri = p.get('redirect_uri');
        if (
          p.get('client_id') !== CLIENT_ID ||
          p.get('response_type') !== 'code' ||
          !redirectUri ||
          p.get('code_challenge_method') !== 'S256' ||
          !p.get('code_challenge') ||
          !(p.get('scope') ?? '').split(' ').includes('openid')
        ) {
          return json(res, 400, { error: 'invalid_request' });
        }
        const code = randomBytes(16).toString('base64url');
        grants.set(code, {
          client_id: CLIENT_ID,
          redirect_uri: redirectUri,
          code_challenge: p.get('code_challenge') as string,
          nonce: p.get('nonce') ?? undefined,
          user: { ...idp.user },
        });
        const back = new URL(redirectUri);
        back.searchParams.set('code', code);
        const state = p.get('state');
        if (state !== null) back.searchParams.set('state', state);
        res.writeHead(302, { location: back.toString() });
        return res.end();
      }

      if (req.method === 'POST' && url.pathname === '/token') {
        const form = new URLSearchParams(await readBody(req));
        // client_secret_basic or client_secret_post
        let clientId = form.get('client_id');
        let secret = form.get('client_secret');
        const basic = req.headers.authorization;
        if (basic?.startsWith('Basic ')) {
          const [id, pw] = Buffer.from(basic.slice(6), 'base64').toString('utf8').split(':');
          clientId = decodeURIComponent(id ?? '');
          secret = decodeURIComponent(pw ?? '');
        }
        if (clientId !== CLIENT_ID || (idp.clientSecret !== null && secret !== idp.clientSecret)) {
          return json(res, 401, { error: 'invalid_client' });
        }
        const code = form.get('code') ?? '';
        const grant = grants.get(code);
        grants.delete(code);
        const verifier = form.get('code_verifier') ?? '';
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        if (
          form.get('grant_type') !== 'authorization_code' ||
          !grant ||
          grant.redirect_uri !== form.get('redirect_uri') ||
          grant.code_challenge !== challenge
        ) {
          return json(res, 400, { error: 'invalid_grant' });
        }
        const now = Math.floor(Date.now() / 1000);
        const t = idp.tamper;
        const claims: Record<string, unknown> = {
          iss: t.issuer ?? issuer,
          sub: grant.user.sub,
          aud: t.audience ?? grant.client_id,
          iat: t.expired ? now - 7200 : now,
          exp: t.expired ? now - 3600 : now + 300,
          ...(grant.nonce !== undefined || t.nonce ? { nonce: t.nonce ?? grant.nonce } : {}),
          ...(grant.user.email !== undefined ? { email: grant.user.email } : {}),
          ...(grant.user.email_verified !== undefined
            ? { email_verified: grant.user.email_verified }
            : {}),
          ...(grant.user.name !== undefined ? { name: grant.user.name } : {}),
        };
        const key = t.badSignature ? rogue.privateKey : signing.privateKey;
        const idToken = signJwt(claims, key, kid);
        return json(res, 200, {
          access_token: randomBytes(16).toString('base64url'),
          token_type: 'Bearer',
          expires_in: 300,
          id_token: idToken,
        });
      }

      json(res, 404, { error: 'not_found' });
    })().catch(() => {
      if (!res.headersSent) json(res, 500, { error: 'server_error' });
    });
  });

  return idp;
}
