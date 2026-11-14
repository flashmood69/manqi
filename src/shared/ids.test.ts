import { describe, expect, test } from 'vitest';
import { createIdGenerator, newId } from './ids.ts';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function timestampOf(id: string): number {
  return Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16);
}

function counterOf(id: string): number {
  return Number.parseInt(id.replaceAll('-', '').slice(13, 16), 16);
}

/** Deterministic "random" bytes: every byte = value. */
function fixedRandom(value: number) {
  return (bytes: Uint8Array) => {
    bytes.fill(value);
  };
}

describe('newId', () => {
  test('returns a UUIDv7 with the current time', () => {
    const before = Date.now();
    const id = newId();
    const after = Date.now();
    expect(id).toMatch(UUID_V7);
    expect(timestampOf(id)).toBeGreaterThanOrEqual(before);
    expect(timestampOf(id)).toBeLessThanOrEqual(after);
  });

  test('ids are unique and strictly increasing', () => {
    const ids = Array.from({ length: 10_000 }, () => newId());
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(ids);
  });
});

describe('createIdGenerator', () => {
  test('encodes the millisecond timestamp, version 7 and the RFC 9562 variant', () => {
    const generate = createIdGenerator({ now: () => 0x0123456789ab, random: fixedRandom(0xff) });
    const id = generate();
    expect(id.slice(0, 13)).toBe('01234567-89ab');
    expect(id).toMatch(UUID_V7);
    // Random bits are all ones, except the counter's reserved top bit and the variant.
    expect(id).toBe('01234567-89ab-77ff-bfff-ffffffffffff');
  });

  test('starts a new millisecond with a fresh random counter (top bit clear)', () => {
    let now = 1000;
    const generate = createIdGenerator({ now: () => now, random: fixedRandom(0xff) });
    expect(counterOf(generate())).toBe(0x7ff);
    now = 1001;
    expect(counterOf(generate())).toBe(0x7ff);
    expect(timestampOf(generate())).toBe(1001);
  });

  test('within one millisecond the counter increments, keeping ids ordered', () => {
    const generate = createIdGenerator({ now: () => 5000, random: fixedRandom(0) });
    const ids = [generate(), generate(), generate()];
    expect(ids.map(counterOf)).toEqual([0, 1, 2]);
    expect(ids.map(timestampOf)).toEqual([5000, 5000, 5000]);
    expect([...ids].sort()).toEqual(ids);
  });

  test('when the counter overflows, borrows the next millisecond', () => {
    const generate = createIdGenerator({ now: () => 5000, random: fixedRandom(0xff) });
    const ids = Array.from({ length: 0x801 }, () => generate()); // 0x7ff … 0xfff, then overflow
    expect(counterOf(ids[0x800] ?? '')).toBe(0xfff);
    const next = generate();
    expect(timestampOf(next)).toBe(5001);
    expect(counterOf(next)).toBe(0x7ff);
    expect([...ids, next].sort()).toEqual([...ids, next]);
  });

  test('a clock that goes backwards never produces smaller ids', () => {
    let now = 10_000;
    const generate = createIdGenerator({ now: () => now, random: fixedRandom(0) });
    const first = generate();
    now = 9_000;
    const second = generate();
    expect(timestampOf(second)).toBe(10_000);
    expect(second > first).toBe(true);
  });

  test('handles the full 48-bit timestamp range', () => {
    const generate = createIdGenerator({ now: () => 2 ** 48 - 1, random: fixedRandom(0) });
    expect(generate().slice(0, 13)).toBe('ffffffff-ffff');
  });
});
