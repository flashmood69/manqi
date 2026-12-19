// Environment configuration (ARCHITECTURE §14). Everything else lives in the `settings` table.
//
// `parseConfig` is pure: it takes the environment and working directory and returns a typed
// config plus warnings, or throws a ConfigError listing every problem. Error messages name
// the variable and the rule, never the rejected value (URLs and passwords may hold secrets).

import { isIP } from 'node:net';
import path from 'node:path';
import { z } from 'zod';

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const MQTT_MODES = ['embedded', 'external', 'off'] as const;
export type MqttMode = (typeof MQTT_MODES)[number];

export type Config = {
  databaseUrl: string;
  /** Absolute path. */
  dataDir: string;
  /** Absolute path of the automatic backups; MANQI_BACKUP_DIR, else `<dataDir>/backups` (B-100). */
  backupDir: string;
  /** MANQI_PG_DUMP: the `pg_dump` executable (a path, or a name found on PATH). */
  pgDump: string;
  port: number;
  /** Base URL without trailing slash, e.g. `https://manqi.example.com`. */
  publicUrl: string;
  /**
   * Base URL printed in QR labels and requester status links (DECISIONS B-27, B-28); without
   * trailing slash. Defaults to `publicUrl`.
   */
  portalUrl: string;
  /**
   * MANQI_TRUST_PROXY: reverse proxies (addresses or CIDR ranges) trusted for X-Forwarded-For,
   * so per-client rate limits see the reporter (B-27). Empty: trust none.
   */
  trustProxy: string[];
  /** Built-in HTTPS when set; `null` when TLS is terminated elsewhere or not used. */
  tls: { certFile: string; keyFile: string } | null;
  mqtt: {
    mode: MqttMode;
    /** Plain MQTT port of the embedded broker (not opened when TLS is configured). */
    port: number;
    /** MQTT over TLS port of the embedded broker, used when TLS certificates are set (B-91). */
    tlsPort: number;
    topicPrefix: string;
    url: string | null;
    username: string | null;
    password: string | null;
  };
  /**
   * The contact push services see in ManQI's VAPID signature (DECISIONS B-68): a `mailto:` or
   * `https:` URL. MANQI_PUSH_CONTACT, else MANQI_PUBLIC_URL when it is https; null turns Web
   * Push off (the in-app list still works).
   */
  pushContact: string | null;
  /** MANQI_INSTALLATION_NAME: shown in the header of PDF reports (DECISIONS B-16, B-75). */
  installationName: string;
  autoMigrate: boolean;
  logLevel: LogLevel;
};

export type ConfigResult = { config: Config; warnings: string[] };

export class ConfigError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(
      [
        'Invalid ManQI configuration:',
        ...problems.map((p) => `  - ${p}`),
        'See .env.example for every setting and its default.',
      ].join('\n'),
    );
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/** An IPv4/IPv6 address, or one with a CIDR prefix length (`10.0.0.0/8`, `fd00::/8`). */
function isAddressOrCidr(value: string): boolean {
  const [address = '', prefix, extra] = value.split('/');
  const version = isIP(address);
  if (version === 0 || extra !== undefined) return false;
  if (prefix === undefined) return true;
  if (!/^\d{1,3}$/.test(prefix)) return false;
  return Number(prefix) <= (version === 4 ? 32 : 128);
}

function hasProtocol(value: string, protocols: string[]): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return protocols.includes(url.protocol) && url.hostname !== '';
}

function portSchema(defaultPort: number) {
  return z
    .string()
    .refine(
      (v) => /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 65535,
      'must be a whole number between 1 and 65535',
    )
    .transform(Number)
    .default(defaultPort);
}

const envSchema = z.object({
  MANQI_DATABASE_URL: z
    .string({ error: 'is required' })
    .refine(
      (v) => hasProtocol(v, ['postgres:', 'postgresql:']),
      'must be a PostgreSQL connection URL like postgres://user:password@host:5432/manqi',
    ),
  MANQI_DATA_DIR: z.string().default('./data'),
  MANQI_BACKUP_DIR: z.string().optional(),
  MANQI_PG_DUMP: z.string().default('pg_dump'),
  MANQI_PORT: portSchema(3000),
  MANQI_PUBLIC_URL: z
    .string()
    .refine((v) => hasProtocol(v, ['http:', 'https:']), 'must be an http:// or https:// URL')
    .optional(),
  MANQI_PORTAL_URL: z
    .string()
    .refine((v) => hasProtocol(v, ['http:', 'https:']), 'must be an http:// or https:// URL')
    .optional(),
  MANQI_TRUST_PROXY: z
    .string()
    .refine(
      (v) => v.split(',').every((entry) => isAddressOrCidr(entry.trim())),
      'must be a comma-separated list of IP addresses or CIDR ranges, e.g. 10.0.0.5,192.168.1.0/24',
    )
    .optional(),
  MANQI_PUSH_CONTACT: z
    .string()
    .refine(
      (v) => hasProtocol(v, ['https:']) || /^mailto:[^@\s]+@[^@\s]+$/.test(v),
      'must be a mailto: address or an https:// URL, e.g. mailto:maintenance-it@example.com',
    )
    .optional(),
  MANQI_INSTALLATION_NAME: z
    .string()
    .trim()
    .min(1, 'must not be blank')
    .max(80, 'must be at most 80 characters')
    .default('ManQI'),
  MANQI_TLS_CERT_FILE: z.string().optional(),
  MANQI_TLS_KEY_FILE: z.string().optional(),
  MANQI_MQTT_MODE: z
    .enum(MQTT_MODES, { error: `must be one of ${MQTT_MODES.join(', ')}` })
    .default('embedded'),
  MANQI_MQTT_PORT: portSchema(1883),
  MANQI_MQTTS_PORT: portSchema(8883),
  MANQI_MQTT_URL: z
    .string()
    .refine(
      (v) => hasProtocol(v, ['mqtt:', 'mqtts:', 'ws:', 'wss:']),
      'must be an mqtt://, mqtts://, ws:// or wss:// URL',
    )
    .optional(),
  MANQI_MQTT_USERNAME: z.string().optional(),
  MANQI_MQTT_PASSWORD: z.string().optional(),
  MANQI_MQTT_TOPIC_PREFIX: z
    .string()
    .refine(
      (v) => !/[+#]/.test(v) && !v.startsWith('/') && !v.endsWith('/'),
      "must not contain '+' or '#' and must not start or end with '/'",
    )
    .default('manqi'),
  MANQI_AUTO_MIGRATE: z
    .enum(['true', 'false'], { error: 'must be true or false' })
    .default('true')
    .transform((v) => v === 'true'),
  MANQI_LOG_LEVEL: z
    .enum(LOG_LEVELS, { error: `must be one of ${LOG_LEVELS.join(', ')}` })
    .default('info'),
});

export function parseConfig(env: Record<string, string | undefined>, cwd: string): ConfigResult {
  // Only known variables; an empty value (`MANQI_PORT=` in .env) counts as unset.
  const input: Record<string, string | undefined> = {};
  for (const key of Object.keys(envSchema.shape)) {
    const value = env[key];
    input[key] = value === '' ? undefined : value;
  }

  const parsed = envSchema.safeParse(input);
  const problems = parsed.success
    ? []
    : parsed.error.issues.map((i) => `${String(i.path[0])} ${i.message}`);

  // Rules across variables only look at presence, so they run on the raw input and are
  // reported together with the per-variable problems.
  if (input.MANQI_TLS_CERT_FILE !== undefined && input.MANQI_TLS_KEY_FILE === undefined) {
    problems.push('MANQI_TLS_KEY_FILE is required when MANQI_TLS_CERT_FILE is set');
  }
  if (input.MANQI_TLS_KEY_FILE !== undefined && input.MANQI_TLS_CERT_FILE === undefined) {
    problems.push('MANQI_TLS_CERT_FILE is required when MANQI_TLS_KEY_FILE is set');
  }
  if (input.MANQI_MQTT_MODE === 'external' && input.MANQI_MQTT_URL === undefined) {
    problems.push('MANQI_MQTT_URL is required when MANQI_MQTT_MODE is external');
  }
  if (!parsed.success || problems.length > 0) throw new ConfigError(problems);
  const e = parsed.data;

  const tls =
    e.MANQI_TLS_CERT_FILE !== undefined && e.MANQI_TLS_KEY_FILE !== undefined
      ? { certFile: e.MANQI_TLS_CERT_FILE, keyFile: e.MANQI_TLS_KEY_FILE }
      : null;

  // DECISIONS A-20: no production switch; an unset public URL falls back to localhost.
  const warnings: string[] = [];
  let publicUrl: string;
  if (e.MANQI_PUBLIC_URL === undefined) {
    publicUrl = `${tls ? 'https' : 'http'}://localhost:${e.MANQI_PORT}`;
    warnings.push(
      `MANQI_PUBLIC_URL is not set; using ${publicUrl}. QR codes and links in notifications will only work on this computer. Set MANQI_PUBLIC_URL to the address users open ManQI with.`,
    );
  } else {
    publicUrl = e.MANQI_PUBLIC_URL.replace(/\/+$/, '');
  }

  const portalUrl = e.MANQI_PORTAL_URL?.replace(/\/+$/, '') ?? publicUrl;
  const trustProxy = (e.MANQI_TRUST_PROXY ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');

  const dataDir = path.resolve(cwd, e.MANQI_DATA_DIR);

  return {
    config: {
      databaseUrl: e.MANQI_DATABASE_URL,
      dataDir,
      backupDir: e.MANQI_BACKUP_DIR
        ? path.resolve(cwd, e.MANQI_BACKUP_DIR)
        : path.join(dataDir, 'backups'),
      pgDump: e.MANQI_PG_DUMP,
      port: e.MANQI_PORT,
      publicUrl,
      portalUrl,
      trustProxy,
      tls,
      mqtt: {
        mode: e.MANQI_MQTT_MODE,
        port: e.MANQI_MQTT_PORT,
        tlsPort: e.MANQI_MQTTS_PORT,
        topicPrefix: e.MANQI_MQTT_TOPIC_PREFIX,
        url: e.MANQI_MQTT_URL ?? null,
        username: e.MANQI_MQTT_USERNAME ?? null,
        password: e.MANQI_MQTT_PASSWORD ?? null,
      },
      pushContact: e.MANQI_PUSH_CONTACT ?? (publicUrl.startsWith('https://') ? publicUrl : null),
      installationName: e.MANQI_INSTALLATION_NAME,
      autoMigrate: e.MANQI_AUTO_MIGRATE,
      logLevel: e.MANQI_LOG_LEVEL,
    },
    warnings,
  };
}

/** Reads `process.env`. The caller (main/cli) logs `warnings` and exits on ConfigError. */
export function loadConfig(): ConfigResult {
  return parseConfig(process.env, process.cwd());
}
