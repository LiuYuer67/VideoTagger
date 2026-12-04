/**
 * Minimal ZIP writer (STORE method) so an in-browser export can arrive as one
 * download instead of N files. PNG payloads are already compressed, so storing
 * them costs almost nothing and keeps this dependency-free.
 */

export interface ZipEntry {
  name: string
  data: Uint8Array
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
})()

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff
  for (let index = 0; index < data.length; index += 1) {
    crc = CRC_TABLE[(crc ^ data[index]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function dosDateTime(date: Date): { time: number; date: number } {
  const time =
    (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2)
  const day =
    (((date.getFullYear() - 1980) & 0x7f) << 9) |
    ((date.getMonth() + 1) << 5) |
    date.getDate()
  return { time, date: day }
}

const encoder = new TextEncoder()
const MAX_UINT32 = 0xffffffff
const MAX_ENTRIES = 0xffff

export function createZip(entries: ZipEntry[], modified = new Date()): Uint8Array {
  if (entries.length > MAX_ENTRIES) {
    throw new Error('The export has too many files for a single archive.')
  }
  const { time, date } = dosDateTime(modified)
  const records = entries.map((entry) => ({
    name: encoder.encode(entry.name),
    data: entry.data,
    crc: crc32(entry.data),
  }))

  let localSize = 0
  let centralSize = 0
  for (const record of records) {
    localSize += 30 + record.name.length + record.data.length
    centralSize += 46 + record.name.length
  }
  const total = localSize + centralSize + 22
  if (total > MAX_UINT32) {
    throw new Error('The export is too large for a single archive.')
  }

  const output = new Uint8Array(total)
  const view = new DataView(output.buffer)
  let offset = 0

  const localOffsets: number[] = []
  for (const record of records) {
    localOffsets.push(offset)
    view.setUint32(offset, 0x04034b50, true)
    offset += 4
    view.setUint16(offset, 20, true)
    offset += 2
    view.setUint16(offset, 0x0800, true) // UTF-8 file names
    offset += 2
    view.setUint16(offset, 0, true) // stored, no compression
    offset += 2
    view.setUint16(offset, time, true)
    offset += 2
    view.setUint16(offset, date, true)
    offset += 2
    view.setUint32(offset, record.crc, true)
    offset += 4
    view.setUint32(offset, record.data.length, true)
    offset += 4
    view.setUint32(offset, record.data.length, true)
    offset += 4
    view.setUint16(offset, record.name.length, true)
    offset += 2
    view.setUint16(offset, 0, true) // extra field length
    offset += 2
    output.set(record.name, offset)
    offset += record.name.length
    output.set(record.data, offset)
    offset += record.data.length
  }

  const centralStart = offset
  records.forEach((record, index) => {
    view.setUint32(offset, 0x02014b50, true)
    offset += 4
    view.setUint16(offset, 20, true) // version made by
    offset += 2
    view.setUint16(offset, 20, true) // version needed
    offset += 2
    view.setUint16(offset, 0x0800, true)
    offset += 2
    view.setUint16(offset, 0, true)
    offset += 2
    view.setUint16(offset, time, true)
    offset += 2
    view.setUint16(offset, date, true)
    offset += 2
    view.setUint32(offset, record.crc, true)
    offset += 4
    view.setUint32(offset, record.data.length, true)
    offset += 4
    view.setUint32(offset, record.data.length, true)
    offset += 4
    view.setUint16(offset, record.name.length, true)
    offset += 2
    view.setUint16(offset, 0, true) // extra
    offset += 2
    view.setUint16(offset, 0, true) // comment
    offset += 2
    view.setUint16(offset, 0, true) // disk number
    offset += 2
    view.setUint16(offset, 0, true) // internal attributes
    offset += 2
    view.setUint32(offset, 0, true) // external attributes
    offset += 4
    view.setUint32(offset, localOffsets[index], true)
    offset += 4
    output.set(record.name, offset)
    offset += record.name.length
  })
  const centralEnd = offset

  view.setUint32(offset, 0x06054b50, true)
  offset += 4
  view.setUint16(offset, 0, true)
  offset += 2
  view.setUint16(offset, 0, true)
  offset += 2
  view.setUint16(offset, records.length, true)
  offset += 2
  view.setUint16(offset, records.length, true)
  offset += 2
  view.setUint32(offset, centralEnd - centralStart, true)
  offset += 4
  view.setUint32(offset, centralStart, true)
  offset += 4
  view.setUint16(offset, 0, true)

  return output
}