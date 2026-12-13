import crypto from 'node:crypto'

export interface WhatsAppStickerExifOptions {
  packName: string
  publisher?: string
  packId?: string
  emojis?: string[]
}

function buildWhatsAppExifPayload(opts: WhatsAppStickerExifOptions): Buffer {
  const packName = String(opts.packName || '').trim().slice(0, 128)
  const publisher = String(opts.publisher || 'Fuddi').trim().slice(0, 64)
  const packId =
    String(opts.packId || '').trim() ||
    `fuddi.${crypto.createHash('md5').update(`${packName}:${publisher}`).digest('hex').slice(0, 16)}`
  const emojis =
    Array.isArray(opts.emojis) && opts.emojis.length > 0 ? opts.emojis.slice(0, 3) : ['💟']

  const jsonObj = {
    'sticker-pack-id': packId,
    'sticker-pack-name': packName || publisher,
    'sticker-pack-publisher': publisher,
    emojis,
  }
  const jsonBuf = Buffer.from(JSON.stringify(jsonObj), 'utf8')

  const exifHeader = Buffer.from([
    0x49, 0x49, 0x2a, 0x00,
    0x08, 0x00, 0x00, 0x00,
    0x01, 0x00,
    0x41, 0x57,
    0x07, 0x00,
    0x00, 0x00, 0x00, 0x00,
    0x16, 0x00, 0x00, 0x00,
  ])
  exifHeader.writeUInt32LE(jsonBuf.length, 14)
  return Buffer.concat([exifHeader, jsonBuf])
}

function makeChunk(fourCC: string, data: Buffer): Buffer {
  const header = Buffer.alloc(8)
  header.write(fourCC, 0, 4, 'ascii')
  header.writeUInt32LE(data.length, 4)
  if (data.length % 2 === 1) {
    return Buffer.concat([header, data, Buffer.from([0x00])])
  }
  return Buffer.concat([header, data])
}

function parseSimpleWebpDimensions(
  fourCC: string,
  data: Buffer
): { width: number; height: number; hasAlpha: boolean } | null {
  if (fourCC === 'VP8L' && data.length >= 5 && data[0] === 0x2f) {
    const bits = data.readUInt32LE(1)
    const width = (bits & 0x3fff) + 1
    const height = ((bits >> 14) & 0x3fff) + 1
    const hasAlpha = Boolean((bits >> 28) & 1)
    return { width, height, hasAlpha }
  }
  if (
    fourCC === 'VP8 ' &&
    data.length >= 10 &&
    data[3] === 0x9d &&
    data[4] === 0x01 &&
    data[5] === 0x2a
  ) {
    const width = data.readUInt16LE(6) & 0x3fff
    const height = data.readUInt16LE(8) & 0x3fff
    return { width, height, hasAlpha: false }
  }
  return null
}

/**
 * Inyecta metadatos EXIF oficiales de WhatsApp (sticker-pack-name / sticker-pack-publisher)
 * dentro de un buffer WebP (estático o animado) sin re-codificar la imagen.
 */
export function injectWhatsAppStickerExif(
  webpBuffer: Buffer,
  opts: WhatsAppStickerExifOptions
): Buffer {
  if (
    webpBuffer.length < 12 ||
    webpBuffer.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    webpBuffer.subarray(8, 12).toString('ascii') !== 'WEBP'
  ) {
    return webpBuffer
  }

  const chunks: Array<{ fourCC: string; data: Buffer }> = []
  let offset = 12
  while (offset + 8 <= webpBuffer.length) {
    const fourCC = webpBuffer.subarray(offset, offset + 4).toString('ascii')
    const size = webpBuffer.readUInt32LE(offset + 4)
    const dataStart = offset + 8
    const dataEnd = Math.min(dataStart + size, webpBuffer.length)
    chunks.push({ fourCC, data: Buffer.from(webpBuffer.subarray(dataStart, dataEnd)) })
    offset = dataStart + size + (size % 2)
  }

  if (chunks.length === 0) return webpBuffer

  const exifChunk = makeChunk('EXIF', buildWhatsAppExifPayload(opts))
  const outChunks: Buffer[] = []

  if (chunks[0].fourCC === 'VP8X' && chunks[0].data.length >= 10) {
    const vp8x = Buffer.from(chunks[0].data)
    vp8x[0] = vp8x[0] | 0x08 // Flag EXIF
    outChunks.push(makeChunk('VP8X', vp8x))
    for (let i = 1; i < chunks.length; i++) {
      if (chunks[i].fourCC === 'EXIF') continue
      outChunks.push(makeChunk(chunks[i].fourCC, chunks[i].data))
    }
    outChunks.push(exifChunk)
  } else {
    const first = chunks[0]
    const dims = parseSimpleWebpDimensions(first.fourCC, first.data)
    if (!dims) return webpBuffer

    const vp8x = Buffer.alloc(10)
    vp8x[0] = 0x08 | (dims.hasAlpha ? 0x10 : 0x00)
    const wMinus1 = Math.max(0, dims.width - 1)
    const hMinus1 = Math.max(0, dims.height - 1)
    vp8x[4] = wMinus1 & 0xff
    vp8x[5] = (wMinus1 >> 8) & 0xff
    vp8x[6] = (wMinus1 >> 16) & 0xff
    vp8x[7] = hMinus1 & 0xff
    vp8x[8] = (hMinus1 >> 8) & 0xff
    vp8x[9] = (hMinus1 >> 16) & 0xff

    outChunks.push(makeChunk('VP8X', vp8x))
    for (const c of chunks) {
      if (c.fourCC === 'EXIF') continue
      outChunks.push(makeChunk(c.fourCC, c.data))
    }
    outChunks.push(exifChunk)
  }

  const body = Buffer.concat(outChunks)
  const riffHeader = Buffer.alloc(12)
  riffHeader.write('RIFF', 0, 4, 'ascii')
  riffHeader.writeUInt32LE(4 + body.length, 4)
  riffHeader.write('WEBP', 8, 4, 'ascii')
  return Buffer.concat([riffHeader, body])
}
