import { expect, test } from 'vitest';
import { createPacketSizeGuard } from './packet-size.ts';

/** A packet with a body of `size` bytes and its remaining length encoded as MQTT does. */
function packet(size: number): Uint8Array {
  const length: number[] = [];
  let n = size;
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 0x80;
    length.push(byte);
  } while (n > 0);
  return new Uint8Array([0x30, ...length, ...new Array(size).fill(7)]);
}

test('packets up to the limit pass, in one chunk or split anywhere', () => {
  const stream = new Uint8Array([...packet(0), ...packet(5), ...packet(300), ...packet(1000)]);
  expect(createPacketSizeGuard(1000)(stream)).toBe(true);
  for (const size of [1, 2, 3, 7, 64]) {
    const guard = createPacketSizeGuard(1000);
    for (let i = 0; i < stream.length; i += size) {
      expect(guard(stream.subarray(i, i + size))).toBe(true);
    }
  }
});

test('a packet announcing more than the limit is refused at its header', () => {
  const guard = createPacketSizeGuard(1000);
  expect(guard(packet(10))).toBe(true);
  // Only the header of the big packet: refused before its body arrives.
  expect(guard(packet(1001).subarray(0, 3))).toBe(false);
  expect(createPacketSizeGuard(262_144)(packet(262_145).subarray(0, 4))).toBe(false);
  expect(createPacketSizeGuard(262_144)(packet(262_144))).toBe(true);
});

test('a remaining length of more than 4 bytes is malformed', () => {
  expect(
    createPacketSizeGuard(Number.MAX_SAFE_INTEGER)(new Uint8Array([0x30, 0x80, 0x80, 0x80, 0x80])),
  ).toBe(false);
});
