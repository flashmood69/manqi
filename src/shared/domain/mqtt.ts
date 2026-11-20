// MQTT topics and payloads (docs/contracts/iot.md §3.1, DECISIONS B-87, B-91): pure parsing
// into the reading sets that ingest() takes, shared by the embedded broker and the external
// broker client. Identifiers, values and instants are checked by ingest() afterwards, so a
// message reads exactly like the equivalent REST request.

import { type ReadingSet, readingSetSchema } from '../schemas/ingest.ts';
import { MAX_READINGS, normalizeAssetCode } from './ingest.ts';

export type ParsedTopic =
  /** Not under `<prefix>/`: the embedded broker disconnects the client. */
  | { kind: 'outside' }
  /** Under the prefix but not `<prefix>/<asset>[/<sensor>]`: `TOPIC_INVALID`. */
  | { kind: 'invalid' }
  | { kind: 'reading'; asset: string; sensor: string | null };

export function parseTopic(prefix: string, topic: string): ParsedTopic {
  if (!topic.startsWith(`${prefix}/`)) return { kind: 'outside' };
  const levels = topic.slice(prefix.length + 1).split('/');
  if (levels.length > 2 || levels.some((level) => level === '')) return { kind: 'invalid' };
  return { kind: 'reading', asset: levels[0] as string, sensor: levels[1] ?? null };
}

/** A decimal number as JSON writes it, optionally surrounded by whitespace (§3.1). */
const PLAIN_NUMBER = /^\s*-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?\s*$/;

const decoder = new TextDecoder('utf-8', { fatal: true });

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The reading sets of a message on a parsed topic, or null for `PAYLOAD_INVALID`:
 * - `<prefix>/<asset>/<sensor>` ← `4.2`, or `{ "v": 4.2, "at"?: "…" }`;
 * - `<prefix>/<asset>` ← one REST reading set whose `asset` may be left out and otherwise
 *   names the topic's asset; at most 500 readings.
 */
export function parsePayload(
  topic: { asset: string; sensor: string | null },
  payload: Uint8Array,
): ReadingSet[] | null {
  let text: string;
  try {
    text = decoder.decode(payload);
  } catch {
    return null;
  }

  if (topic.sensor !== null) {
    if (PLAIN_NUMBER.test(text)) {
      return [{ asset: topic.asset, readings: { [topic.sensor]: Number(text) } }];
    }
    const body = json(text);
    if (!isObject(body) || !('v' in body)) return null;
    const { v, at, ...rest } = body;
    if (Object.keys(rest).length > 0 || (at !== undefined && typeof at !== 'string')) return null;
    return [
      { asset: topic.asset, ...(at === undefined ? {} : { at }), readings: { [topic.sensor]: v } },
    ];
  }

  const body = json(text);
  if (!isObject(body)) return null;
  const parsed = readingSetSchema.safeParse({ asset: topic.asset, ...body });
  if (!parsed.success) return null;
  // `asset` in the payload must name the topic's asset (codes compare as stored, upper-case).
  if ('asset' in body) {
    const named = normalizeAssetCode(parsed.data.asset);
    if (named === null || named !== normalizeAssetCode(topic.asset)) return null;
  }
  if (Object.keys(parsed.data.readings).length > MAX_READINGS) return null;
  return [{ ...parsed.data, asset: topic.asset }];
}
