// The 256 KB MQTT packet limit (docs/contracts/iot.md §3.2, DECISIONS B-91). Aedes has no
// packet-size option, so the embedded broker watches the bytes Aedes reads and closes a
// connection as soon as a packet header announces more than the limit: the oversized body is
// never buffered in full.
//
// An MQTT packet is one byte of type and flags, the "remaining length" in 1–4 bytes of 7 bits
// each (low bits first, high bit = more bytes follow), then that many bytes.

/** Returns a checker fed with the connection's bytes in order; false = close the connection. */
export function createPacketSizeGuard(maxRemaining: number): (chunk: Uint8Array) => boolean {
  let phase: 'type' | 'length' | 'body' = 'type';
  let length = 0;
  let multiplier = 1;
  let lengthBytes = 0;
  let remaining = 0;

  return (chunk) => {
    let i = 0;
    while (i < chunk.length) {
      if (phase === 'type') {
        i += 1;
        phase = 'length';
        length = 0;
        multiplier = 1;
        lengthBytes = 0;
      } else if (phase === 'length') {
        const byte = chunk[i] as number;
        i += 1;
        length += (byte & 0x7f) * multiplier;
        multiplier *= 128;
        lengthBytes += 1;
        if ((byte & 0x80) === 0) {
          if (length > maxRemaining) return false;
          remaining = length;
          phase = remaining > 0 ? 'body' : 'type';
        } else if (lengthBytes === 4) {
          // A fifth length byte is malformed MQTT.
          return false;
        }
      } else {
        const take = Math.min(remaining, chunk.length - i);
        i += take;
        remaining -= take;
        if (remaining === 0) phase = 'type';
      }
    }
    return true;
  };
}
