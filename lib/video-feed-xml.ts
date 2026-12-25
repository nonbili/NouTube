import { XMLParser } from 'fast-xml-parser'

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
})

export function parseVideoFeed(xml: string) {
  // A truncated response can still parse to a feed object without validation.
  return parser.parse(xml, true)?.feed
}
