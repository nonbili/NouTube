// The media server answers in UMP: a run of parts, each a type, a size and a
// payload. A reply that only tells the player to come back later is a few dozen
// bytes, with the wait in its NEXT_REQUEST_POLICY part.
const NEXT_REQUEST_POLICY = 35
const MEDIA_PARTS = [20, 21]
const BACKOFF_MS_FIELD = 4

// UMP's own integers: the leading ones of the first byte give the length.
function readSize(bytes: Uint8Array, at: number): [number, number] {
  const first = bytes[at]
  const length = first < 0x80 ? 1 : first < 0xc0 ? 2 : first < 0xe0 ? 3 : first < 0xf0 ? 4 : 5
  if (at + length > bytes.length) throw new RangeError('Truncated UMP size')
  let value = length === 5 ? 0 : first & (0xff >> length)
  let scale = length === 5 ? 1 : 2 ** (8 - length)
  for (let i = 1; i < length; i++, scale *= 256) value += bytes[at + i] * scale
  return [value, at + length]
}

function readVarint(bytes: Uint8Array, at: number): [number, number] {
  for (let value = 0, scale = 1; at < bytes.length; scale *= 128) {
    const byte = bytes[at++]
    value += (byte & 0x7f) * scale
    if (byte < 0x80) return [value, at]
  }
  throw new RangeError('Truncated varint')
}

function readBackoff(policy: Uint8Array) {
  for (let at = 0; at < policy.length; ) {
    let tag: number, value: number
    ;[tag, at] = readVarint(policy, at)
    const wire = tag & 7
    if (wire === 0) {
      ;[value, at] = readVarint(policy, at)
      if (tag >> 3 === BACKOFF_MS_FIELD) return value
    } else if (wire === 2) {
      ;[value, at] = readVarint(policy, at)
      at += value
    } else if (wire === 5) at += 4
    else if (wire === 1) at += 8
    else break
  }
  return 0
}

/* Whether a complete reply carries media and, if not, how long it asks the
 * player to wait. One that cannot be read counts as media: nothing to act on. */
export function readMediaReply(bytes: Uint8Array): { media: boolean; waitMs: number } {
  const media = { media: true, waitMs: 0 }
  let waitMs = 0
  try {
    for (let at = 0; at < bytes.length; ) {
      let type: number, size: number
      ;[type, at] = readSize(bytes, at)
      ;[size, at] = readSize(bytes, at)
      if (MEDIA_PARTS.includes(type) || at + size > bytes.length) return media
      if (type === NEXT_REQUEST_POLICY) waitMs = readBackoff(bytes.subarray(at, at + size))
      at += size
    }
  } catch {
    return media
  }
  return { media: false, waitMs }
}
