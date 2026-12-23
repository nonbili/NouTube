import { expect, it } from 'bun:test'
import { readMediaReply } from './media-wait'

const part = (type: number, payload: number[]) => [type, payload.length, ...payload]
const reply = (...parts: number[][]) => new Uint8Array(parts.flat())
// Field 4 as a varint, then an empty field 7, as the server sends them.
const WAIT_4000 = part(35, [0x20, 0xa0, 0x1f, 0x3a, 0])

const MEDIA = { media: true, waitMs: 0 }

it('reads the wait out of a reply that carries no media', () => {
  expect(readMediaReply(reply(part(67, [8, 1]), WAIT_4000))).toEqual({ media: false, waitMs: 4000 })
  // A size of 128 and up takes two bytes: 0x80 | low 6 bits, then the rest.
  const long = [57, 0x80 | (200 & 0x3f), 200 >> 6, ...new Array(200).fill(0)]
  expect(readMediaReply(reply(long, WAIT_4000))).toEqual({ media: false, waitMs: 4000 })
  expect(readMediaReply(reply(part(35, [8, 1, 0x3a, 0])))).toEqual({ media: false, waitMs: 0 })
})

it('takes media, and bytes it cannot read, as nothing to wait for', () => {
  expect(readMediaReply(reply(part(20, [8, 1]), WAIT_4000))).toEqual(MEDIA)
  expect(readMediaReply(reply(WAIT_4000).subarray(0, 4))).toEqual(MEDIA)
  expect(readMediaReply(new Uint8Array([0xff]))).toEqual(MEDIA)
})
