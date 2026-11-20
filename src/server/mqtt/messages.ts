// One MQTT message → ingest() (docs/contracts/iot.md §3, DECISIONS B-91), for the embedded
// broker and the external broker client alike. MQTT cannot answer, so every refusal goes to
// the sender's error report (§5).

import {
  DEFAULT_IOT_SETTINGS,
  type IotSettings,
  MAX_PAYLOAD_BYTES,
} from '../../shared/domain/ingest.ts';
import { parsePayload, parseTopic } from '../../shared/domain/mqtt.ts';
import type { Db } from '../db/connection.ts';
import { ingest } from '../ingest/ingest.ts';
import { EXTERNAL_BROKER, type IngestRuntime } from '../ingest/runtime.ts';

export type MessageDeps = {
  db: Db;
  now: () => Date;
  runtime: IngestRuntime;
  prefix: string;
  settings?: IotSettings;
};

/** An API key of the embedded broker (rate-limited, its sites only), or the external broker. */
export type MessageSender = { key_id: string; site_ids: readonly string[] } | 'external';

/**
 * Handles one message. `outside`: the topic is not under the prefix (the embedded broker
 * disconnects; the external client reports it). Database errors are thrown, so the caller
 * does not acknowledge the message and the sender delivers it again.
 */
export async function handleMessage(
  deps: MessageDeps,
  sender: MessageSender,
  topic: string,
  payload: Uint8Array,
): Promise<'outside' | 'handled'> {
  const now = deps.now();
  const settings = deps.settings ?? DEFAULT_IOT_SETTINGS;
  const reportKey = sender === 'external' ? EXTERNAL_BROKER : sender.key_id;
  const parsed = parseTopic(deps.prefix, topic);
  const refuse = (
    code: 'TOPIC_INVALID' | 'PAYLOAD_INVALID' | 'RATE_LIMITED',
    asset: string | null = null,
    sensor: string | null = null,
  ) =>
    deps.runtime.refuse(reportKey, now, { channel: 'mqtt', code, asset, sensor, at: null, topic });

  if (parsed.kind === 'outside') {
    if (sender === 'external') refuse('TOPIC_INVALID');
    return 'outside';
  }
  // Every message of a key counts against its rate, refused ones too, as REST requests do.
  if (sender !== 'external' && !deps.runtime.take(sender.key_id, now, settings.ingest_rate_per_s)) {
    refuse('RATE_LIMITED');
    return 'handled';
  }
  if (parsed.kind === 'invalid') {
    refuse('TOPIC_INVALID');
    return 'handled';
  }
  const sets = payload.length > MAX_PAYLOAD_BYTES ? null : parsePayload(parsed, payload);
  if (sets === null) {
    refuse('PAYLOAD_INVALID', parsed.asset, parsed.sensor);
    return 'handled';
  }
  const result = await ingest(
    { db: deps.db, now, settings },
    { site_ids: sender === 'external' ? null : sender.site_ids },
    sets,
  );
  deps.runtime.record(reportKey, now, 'mqtt', result, topic);
  return 'handled';
}
