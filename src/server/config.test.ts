import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { ConfigError, parseConfig } from './config.ts';

const CWD = path.resolve('/srv/manqi');
const DB_URL = 'postgres://manqi:s3cret-db@localhost:5432/manqi';

function parse(env: Record<string, string | undefined>) {
  return parseConfig({ MANQI_DATABASE_URL: DB_URL, ...env }, CWD);
}

function errorOf(env: Record<string, string | undefined>): ConfigError {
  try {
    parseConfig(env, CWD);
  } catch (err) {
    if (err instanceof ConfigError) return err;
    throw err;
  }
  throw new Error('expected parseConfig to throw ConfigError');
}

describe('parseConfig defaults', () => {
  test('only MANQI_DATABASE_URL set gives the documented defaults', () => {
    const { config } = parse({});
    expect(config).toEqual({
      databaseUrl: DB_URL,
      dataDir: path.resolve(CWD, 'data'),
      backupDir: path.resolve(CWD, 'data', 'backups'),
      pgDump: 'pg_dump',
      port: 3000,
      publicUrl: 'http://localhost:3000',
      portalUrl: 'http://localhost:3000',
      trustProxy: [],
      tls: null,
      mqtt: {
        mode: 'embedded',
        port: 1883,
        tlsPort: 8883,
        topicPrefix: 'manqi',
        url: null,
        username: null,
        password: null,
      },
      pushContact: null,
      installationName: 'ManQI',
      autoMigrate: true,
      logLevel: 'info',
    });
  });

  test('empty strings count as unset', () => {
    const { config } = parse({ MANQI_PORT: '', MANQI_LOG_LEVEL: '', MANQI_PUBLIC_URL: '' });
    expect(config.port).toBe(3000);
    expect(config.logLevel).toBe('info');
    expect(config.publicUrl).toBe('http://localhost:3000');
  });

  test('ignores variables it does not know', () => {
    expect(() => parse({ PATH: '/usr/bin', MANQI_TEST_DATABASE_URL: 'x' })).not.toThrow();
  });
});

describe('MANQI_DATABASE_URL', () => {
  test('is required', () => {
    expect(errorOf({}).problems).toEqual(['MANQI_DATABASE_URL is required']);
  });

  test('accepts postgresql:// and query parameters', () => {
    const url = 'postgresql://u:p@db.example.com:5432/manqi?sslmode=require';
    expect(parse({ MANQI_DATABASE_URL: url }).config.databaseUrl).toBe(url);
  });

  test('rejects other schemes and unparsable values', () => {
    for (const url of ['mysql://u:p@h/db', 'postgres://', 'localhost:5432/manqi']) {
      expect(errorOf({ MANQI_DATABASE_URL: url }).problems).toEqual([
        'MANQI_DATABASE_URL must be a PostgreSQL connection URL like postgres://user:password@host:5432/manqi',
      ]);
    }
  });
});

describe('server settings', () => {
  test('MANQI_DATA_DIR is resolved against the working directory', () => {
    expect(parse({ MANQI_DATA_DIR: 'var/manqi' }).config.dataDir).toBe(
      path.resolve(CWD, 'var/manqi'),
    );
    const abs = path.resolve('/var/lib/manqi');
    expect(parse({ MANQI_DATA_DIR: abs }).config.dataDir).toBe(abs);
  });

  test('MANQI_BACKUP_DIR defaults to backups in the data directory, else is resolved', () => {
    expect(parse({ MANQI_DATA_DIR: 'var/manqi' }).config.backupDir).toBe(
      path.resolve(CWD, 'var/manqi', 'backups'),
    );
    expect(parse({ MANQI_BACKUP_DIR: 'd/backups' }).config.backupDir).toBe(
      path.resolve(CWD, 'd/backups'),
    );
    expect(parse({ MANQI_BACKUP_DIR: '' }).config.backupDir).toBe(
      path.resolve(CWD, 'data', 'backups'),
    );
  });

  test('MANQI_PG_DUMP is kept as given', () => {
    const exe = 'C:\\Program Files\\PostgreSQL\\18\\bin\\pg_dump.exe';
    expect(parse({ MANQI_PG_DUMP: exe }).config.pgDump).toBe(exe);
  });

  test('MANQI_PORT accepts 1..65535', () => {
    expect(parse({ MANQI_PORT: '1' }).config.port).toBe(1);
    expect(parse({ MANQI_PORT: '65535' }).config.port).toBe(65535);
  });

  test('MANQI_PORT rejects non-numbers and out-of-range values', () => {
    for (const value of ['0', '65536', 'abc', '30.5', '-1', ' 3000']) {
      expect(errorOf({ MANQI_DATABASE_URL: DB_URL, MANQI_PORT: value }).problems).toEqual([
        'MANQI_PORT must be a whole number between 1 and 65535',
      ]);
    }
  });

  test('MANQI_AUTO_MIGRATE accepts only true or false', () => {
    expect(parse({ MANQI_AUTO_MIGRATE: 'false' }).config.autoMigrate).toBe(false);
    expect(parse({ MANQI_AUTO_MIGRATE: 'true' }).config.autoMigrate).toBe(true);
    expect(errorOf({ MANQI_DATABASE_URL: DB_URL, MANQI_AUTO_MIGRATE: 'yes' }).problems).toEqual([
      'MANQI_AUTO_MIGRATE must be true or false',
    ]);
  });

  test('MANQI_LOG_LEVEL accepts Pino levels only', () => {
    expect(parse({ MANQI_LOG_LEVEL: 'debug' }).config.logLevel).toBe('debug');
    expect(errorOf({ MANQI_DATABASE_URL: DB_URL, MANQI_LOG_LEVEL: 'verbose' }).problems).toEqual([
      'MANQI_LOG_LEVEL must be one of fatal, error, warn, info, debug, trace, silent',
    ]);
  });
});

describe('MANQI_PORTAL_URL (DECISIONS B-27, B-28)', () => {
  test('defaults to MANQI_PUBLIC_URL', () => {
    const { config } = parse({ MANQI_PUBLIC_URL: 'https://manqi.intranet.test' });
    expect(config.portalUrl).toBe('https://manqi.intranet.test');
  });

  test('when set, is used for labels; a trailing slash is removed', () => {
    const { config, warnings } = parse({
      MANQI_PUBLIC_URL: 'https://manqi.intranet.test',
      MANQI_PORTAL_URL: 'https://report.example.test/',
    });
    expect(config.portalUrl).toBe('https://report.example.test');
    expect(config.publicUrl).toBe('https://manqi.intranet.test');
    expect(warnings).toEqual([]);
  });

  test('rejects non-http URLs', () => {
    expect(
      errorOf({ MANQI_DATABASE_URL: DB_URL, MANQI_PORTAL_URL: 'report.example.test' }).problems,
    ).toEqual(['MANQI_PORTAL_URL must be an http:// or https:// URL']);
  });
});

describe('MANQI_TRUST_PROXY (DECISIONS B-27)', () => {
  test('unset: no proxy is trusted', () => {
    expect(parse({}).config.trustProxy).toEqual([]);
  });

  test('a comma-separated list of addresses and CIDR ranges', () => {
    const { config } = parse({ MANQI_TRUST_PROXY: ' 10.0.0.5, 192.168.1.0/24,fd00::/8 ,::1' });
    expect(config.trustProxy).toEqual(['10.0.0.5', '192.168.1.0/24', 'fd00::/8', '::1']);
  });

  test('rejects names, bad ranges and junk', () => {
    for (const value of [
      'proxy.local',
      '10.0.0.0/33',
      'fd00::/129',
      '10.0.0.1/8/1',
      '10.0.0.1/x',
      '10.0.0.1,,',
    ]) {
      expect(
        errorOf({ MANQI_DATABASE_URL: DB_URL, MANQI_TRUST_PROXY: value }).problems,
        value,
      ).toEqual([
        'MANQI_TRUST_PROXY must be a comma-separated list of IP addresses or CIDR ranges, e.g. 10.0.0.5,192.168.1.0/24',
      ]);
    }
  });
});

describe('MANQI_INSTALLATION_NAME', () => {
  test('names the installation in PDF headers; trimmed, 1–80 characters', () => {
    expect(
      parse({ MANQI_INSTALLATION_NAME: '  Plant maintenance  ' }).config.installationName,
    ).toBe('Plant maintenance');
    expect(
      errorOf({ MANQI_DATABASE_URL: DB_URL, MANQI_INSTALLATION_NAME: 'x'.repeat(81) }).problems,
    ).toEqual(['MANQI_INSTALLATION_NAME must be at most 80 characters']);
  });
});

describe('MANQI_PUSH_CONTACT', () => {
  test('defaults to an https MANQI_PUBLIC_URL, else push is off', () => {
    expect(parse({ MANQI_PUBLIC_URL: 'https://manqi.example.com/' }).config.pushContact).toBe(
      'https://manqi.example.com',
    );
    expect(parse({ MANQI_PUBLIC_URL: 'http://manqi.internal' }).config.pushContact).toBeNull();
  });

  test('accepts a mailto: address or an https URL', () => {
    for (const contact of ['mailto:it@example.com', 'https://example.com/contact']) {
      expect(parse({ MANQI_PUSH_CONTACT: contact }).config.pushContact).toBe(contact);
    }
  });

  test('rejects anything else', () => {
    for (const contact of ['it@example.com', 'mailto:nobody', 'http://example.com', 'ftp://x']) {
      expect(errorOf({ MANQI_DATABASE_URL: DB_URL, MANQI_PUSH_CONTACT: contact }).problems).toEqual(
        [
          'MANQI_PUSH_CONTACT must be a mailto: address or an https:// URL, e.g. mailto:maintenance-it@example.com',
        ],
      );
    }
  });
});

describe('MANQI_PUBLIC_URL', () => {
  test('when unset, defaults to localhost on MANQI_PORT with a warning', () => {
    const { config, warnings } = parse({ MANQI_PORT: '8080' });
    expect(config.publicUrl).toBe('http://localhost:8080');
    expect(warnings).toEqual([
      'MANQI_PUBLIC_URL is not set; using http://localhost:8080. QR codes and links in notifications will only work on this computer. Set MANQI_PUBLIC_URL to the address users open ManQI with.',
    ]);
  });

  test('when unset with built-in TLS, the default uses https', () => {
    const { config } = parse({ MANQI_TLS_CERT_FILE: 'c.pem', MANQI_TLS_KEY_FILE: 'k.pem' });
    expect(config.publicUrl).toBe('https://localhost:3000');
  });

  test('when set, no warning and a trailing slash is removed', () => {
    const { config, warnings } = parse({ MANQI_PUBLIC_URL: 'https://manqi.example.com/' });
    expect(config.publicUrl).toBe('https://manqi.example.com');
    expect(warnings).toEqual([]);
  });

  test('keeps a path prefix', () => {
    const { config } = parse({ MANQI_PUBLIC_URL: 'https://example.com/manqi/' });
    expect(config.publicUrl).toBe('https://example.com/manqi');
  });

  test('rejects non-http URLs', () => {
    for (const url of ['ftp://example.com', 'manqi.example.com']) {
      expect(errorOf({ MANQI_DATABASE_URL: DB_URL, MANQI_PUBLIC_URL: url }).problems).toEqual([
        'MANQI_PUBLIC_URL must be an http:// or https:// URL',
      ]);
    }
  });
});

describe('TLS', () => {
  test('both files set enables built-in HTTPS', () => {
    const { config } = parse({ MANQI_TLS_CERT_FILE: 'cert.pem', MANQI_TLS_KEY_FILE: 'key.pem' });
    expect(config.tls).toEqual({ certFile: 'cert.pem', keyFile: 'key.pem' });
  });

  test('only one file set is an error naming the missing one', () => {
    expect(
      errorOf({ MANQI_DATABASE_URL: DB_URL, MANQI_TLS_CERT_FILE: 'cert.pem' }).problems,
    ).toEqual(['MANQI_TLS_KEY_FILE is required when MANQI_TLS_CERT_FILE is set']);
    expect(errorOf({ MANQI_DATABASE_URL: DB_URL, MANQI_TLS_KEY_FILE: 'key.pem' }).problems).toEqual(
      ['MANQI_TLS_CERT_FILE is required when MANQI_TLS_KEY_FILE is set'],
    );
  });
});

describe('MQTT', () => {
  test('external mode with broker connection', () => {
    const { config } = parse({
      MANQI_MQTT_MODE: 'external',
      MANQI_MQTT_URL: 'mqtts://broker.example.com:8883',
      MANQI_MQTT_USERNAME: 'manqi',
      MANQI_MQTT_PASSWORD: 'broker-pass',
      MANQI_MQTT_TOPIC_PREFIX: 'plant/manqi',
    });
    expect(config.mqtt).toEqual({
      mode: 'external',
      port: 1883,
      tlsPort: 8883,
      topicPrefix: 'plant/manqi',
      url: 'mqtts://broker.example.com:8883',
      username: 'manqi',
      password: 'broker-pass',
    });
  });

  test('accepts mqtt, mqtts, ws and wss broker URLs', () => {
    for (const url of ['mqtt://b:1883', 'mqtts://b', 'ws://b/mqtt', 'wss://b/mqtt']) {
      expect(parse({ MANQI_MQTT_MODE: 'external', MANQI_MQTT_URL: url }).config.mqtt.url).toBe(url);
    }
  });

  test('off mode and custom embedded port', () => {
    expect(parse({ MANQI_MQTT_MODE: 'off' }).config.mqtt.mode).toBe('off');
    expect(parse({ MANQI_MQTT_PORT: '8883' }).config.mqtt.port).toBe(8883);
    expect(parse({}).config.mqtt.tlsPort).toBe(8883);
    expect(parse({ MANQI_MQTTS_PORT: '9883' }).config.mqtt.tlsPort).toBe(9883);
  });

  test('external mode requires MANQI_MQTT_URL', () => {
    expect(errorOf({ MANQI_DATABASE_URL: DB_URL, MANQI_MQTT_MODE: 'external' }).problems).toEqual([
      'MANQI_MQTT_URL is required when MANQI_MQTT_MODE is external',
    ]);
  });

  test('rejects unknown modes, bad URLs, bad ports and invalid topic prefixes', () => {
    expect(
      errorOf({
        MANQI_DATABASE_URL: DB_URL,
        MANQI_MQTT_MODE: 'cloud',
        MANQI_MQTT_URL: 'http://broker',
        MANQI_MQTT_PORT: '99999',
      }).problems,
    ).toEqual([
      'MANQI_MQTT_MODE must be one of embedded, external, off',
      'MANQI_MQTT_PORT must be a whole number between 1 and 65535',
      'MANQI_MQTT_URL must be an mqtt://, mqtts://, ws:// or wss:// URL',
    ]);
    for (const prefix of ['manqi/#', 'a+b', '/manqi', 'manqi/']) {
      expect(
        errorOf({ MANQI_DATABASE_URL: DB_URL, MANQI_MQTT_TOPIC_PREFIX: prefix }).problems,
      ).toEqual([
        "MANQI_MQTT_TOPIC_PREFIX must not contain '+' or '#' and must not start or end with '/'",
      ]);
    }
  });
});

describe('ConfigError', () => {
  test('reports every problem at once in a readable message', () => {
    const err = errorOf({ MANQI_PORT: 'x', MANQI_LOG_LEVEL: 'loud' });
    expect(err.problems).toEqual([
      'MANQI_DATABASE_URL is required',
      'MANQI_PORT must be a whole number between 1 and 65535',
      'MANQI_LOG_LEVEL must be one of fatal, error, warn, info, debug, trace, silent',
    ]);
    expect(err.message).toBe(
      [
        'Invalid ManQI configuration:',
        '  - MANQI_DATABASE_URL is required',
        '  - MANQI_PORT must be a whole number between 1 and 65535',
        '  - MANQI_LOG_LEVEL must be one of fatal, error, warn, info, debug, trace, silent',
        'See .env.example for every setting and its default.',
      ].join('\n'),
    );
    expect(err.name).toBe('ConfigError');
  });

  test('reports rules across variables together with per-variable problems', () => {
    expect(
      errorOf({ MANQI_PORT: '0', MANQI_MQTT_MODE: 'external', MANQI_TLS_KEY_FILE: 'k.pem' })
        .problems,
    ).toEqual([
      'MANQI_DATABASE_URL is required',
      'MANQI_PORT must be a whole number between 1 and 65535',
      'MANQI_TLS_CERT_FILE is required when MANQI_TLS_KEY_FILE is set',
      'MANQI_MQTT_URL is required when MANQI_MQTT_MODE is external',
    ]);
  });

  test('never includes the rejected values, which may be secrets', () => {
    const err = errorOf({
      MANQI_DATABASE_URL: 'mysql://manqi:s3cret-db@localhost/manqi',
      MANQI_MQTT_URL: 'http://user:s3cret-mqtt@broker',
      MANQI_MQTT_PASSWORD: 's3cret-pass',
      MANQI_PORT: 's3cret-port',
    });
    expect(err.message).not.toMatch(/s3cret/);
  });
});
