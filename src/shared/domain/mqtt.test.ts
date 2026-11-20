import { describe, expect, test } from 'vitest';
import { parsePayload, parseTopic } from './mqtt.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

describe('parseTopic (contracts/iot.md §3.1)', () => {
  test.each([
    ['manqi/PUMP-03/pressure', { kind: 'reading', asset: 'PUMP-03', sensor: 'pressure' }],
    ['manqi/PUMP-03', { kind: 'reading', asset: 'PUMP-03', sensor: null }],
    // Identifiers are checked by ingest(), like REST.
    ['manqi/pump 03/Pressure', { kind: 'reading', asset: 'pump 03', sensor: 'Pressure' }],
    ['manqi/PUMP-03/pressure/x', { kind: 'invalid' }],
    ['manqi//pressure', { kind: 'invalid' }],
    ['manqi/PUMP-03/', { kind: 'invalid' }],
    ['manqi/', { kind: 'invalid' }],
    ['manqi', { kind: 'outside' }],
    ['manqix/PUMP-03', { kind: 'outside' }],
    ['other/PUMP-03/pressure', { kind: 'outside' }],
    ['$SYS/broker', { kind: 'outside' }],
  ])('%s', (topic, parsed) => {
    expect(parseTopic('manqi', topic)).toEqual(parsed);
  });

  test('the prefix may have levels of its own', () => {
    expect(parseTopic('plant/a', 'plant/a/P-1/t')).toEqual({
      kind: 'reading',
      asset: 'P-1',
      sensor: 't',
    });
  });
});

describe('parsePayload on a sensor topic', () => {
  const topic = { asset: 'PUMP-03', sensor: 'pressure' };

  test.each([
    ['4.2', 4.2],
    [' -0.5\n', -0.5],
    ['1e3', 1000],
    ['0', 0],
  ])('plain number %j', (text, value) => {
    expect(parsePayload(topic, bytes(text))).toEqual([
      { asset: 'PUMP-03', readings: { pressure: value } },
    ]);
  });

  test('{ v, at } and { v }', () => {
    expect(parsePayload(topic, bytes('{"v":4.2,"at":"2026-11-14T10:00:00Z"}'))).toEqual([
      { asset: 'PUMP-03', at: '2026-11-14T10:00:00Z', readings: { pressure: 4.2 } },
    ]);
    expect(parsePayload(topic, bytes('{"v":4.2}'))).toEqual([
      { asset: 'PUMP-03', readings: { pressure: 4.2 } },
    ]);
    // A non-number `v` is a reading with a bad value (VALUE_INVALID), not a bad payload.
    expect(parsePayload(topic, bytes('{"v":"x"}'))).toEqual([
      { asset: 'PUMP-03', readings: { pressure: 'x' } },
    ]);
  });

  test.each([
    '',
    'abc',
    '4,2',
    '04',
    '.5',
    '+1',
    'NaN',
    'true',
    '[4.2]',
    '"4.2"',
    '{"value":4.2}',
    '{"v":4.2,"unit":"bar"}',
    '{"v":4.2,"at":5}',
    '{"v":',
  ])('%j is refused', (text) => {
    expect(parsePayload(topic, bytes(text))).toBeNull();
  });

  test('bytes that are not UTF-8 are refused', () => {
    expect(parsePayload(topic, new Uint8Array([0xff, 0xfe]))).toBeNull();
  });
});

describe('parsePayload on an asset topic', () => {
  const topic = { asset: 'PUMP-03', sensor: null };
  const readings = (n: number) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`s${i}`, 1]));

  test('a reading set; `asset` may be left out or name the topic’s asset', () => {
    const set = { at: '2026-11-14T10:00:00Z', readings: { pressure: 4.2, temp: 61.5 } };
    const expected = [{ asset: 'PUMP-03', ...set }];
    expect(parsePayload(topic, bytes(JSON.stringify(set)))).toEqual(expected);
    expect(parsePayload(topic, bytes(JSON.stringify({ asset: 'pump-03', ...set })))).toEqual(
      expected,
    );
    expect(parsePayload(topic, bytes(JSON.stringify({ readings: readings(500) })))).toHaveLength(1);
  });

  test('an invalid asset code in the topic is left to ingest() (ASSET_UNKNOWN)', () => {
    expect(parsePayload({ asset: 'P 1', sensor: null }, bytes('{"readings":{"a":1}}'))).toEqual([
      { asset: 'P 1', readings: { a: 1 } },
    ]);
  });

  test.each([
    ['another asset', { asset: 'PUMP-04', readings: { a: 1 } }],
    ['an invalid asset', { asset: 'PUMP 04', readings: { a: 1 } }],
    ['no readings', { readings: {} }],
    ['an unknown field', { readings: { a: 1 }, time: 'x' }],
    ['a wrong type', { readings: { a: 1 }, at: 5 }],
    ['an array', [{ readings: { a: 1 } }]],
    ['a number', 4.2],
    ['more than 500 readings', { readings: readings(501) }],
  ])('%s is refused', (_, body) => {
    expect(parsePayload(topic, bytes(JSON.stringify(body)))).toBeNull();
  });

  test('text that is not JSON is refused', () => {
    expect(parsePayload(topic, bytes('{readings'))).toBeNull();
  });
});
