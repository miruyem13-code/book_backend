const { AppError } = require('./errors')

const limits = Object.freeze({
  COVER: 5 * 1024 * 1024,
  BOOK_CONTENT: 250 * 1024 * 1024,
  AUDIO: 1024 * 1024 * 1024,
})

const allowedTypes = Object.freeze({
  COVER: new Set(['image/jpeg', 'image/png', 'image/webp']),
  BOOK_CONTENT: new Set(['application/epub+zip', 'application/pdf']),
  AUDIO: new Set(['audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/x-wav', 'audio/x-m4a']),
})

function validateUpload(kind, mimeType, sizeBytes, fileName) {
  const maxBytes = limits[kind]
  if (!maxBytes || !allowedTypes[kind]?.has(mimeType)) {
    throw new AppError(400, 'UNSUPPORTED_FILE_TYPE', 'The file type is not supported')
  }
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > maxBytes) {
    throw new AppError(400, 'INVALID_FILE_SIZE', `File size must be between 1 byte and ${maxBytes} bytes`)
  }
  if (typeof fileName !== 'string' || fileName.length < 1 || fileName.length > 255 || /[\\/\u0000-\u001f]/u.test(fileName)) {
    throw new AppError(400, 'INVALID_FILE_NAME', 'The file name is invalid')
  }
}

function verifyFileSignature(kind, mimeType, prefix) {
  const startsWith = (bytes) => prefix.subarray(0, bytes.length).equals(bytes)
  const valid = kind === 'COVER' ? (
    (mimeType === 'image/jpeg' && startsWith(Buffer.from([0xff, 0xd8, 0xff])))
    || (mimeType === 'image/png' && startsWith(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    || (mimeType === 'image/webp' && startsWith(Buffer.from('RIFF')) && prefix.subarray(8, 12).equals(Buffer.from('WEBP')))
  ) : kind === 'BOOK_CONTENT' ? (
    (mimeType === 'application/pdf' && startsWith(Buffer.from('%PDF-')))
    || (mimeType === 'application/epub+zip' && startsWith(Buffer.from([0x50, 0x4b, 0x03, 0x04])))
  ) : kind === 'AUDIO' ? (
    (mimeType === 'audio/mpeg' && (startsWith(Buffer.from('ID3')) || (prefix[0] === 0xff && (prefix[1] & 0xe0) === 0xe0)))
    || ((mimeType === 'audio/mp4' || mimeType === 'audio/x-m4a') && prefix.subarray(4, 8).equals(Buffer.from('ftyp')))
    || (mimeType === 'audio/aac' && prefix[0] === 0xff && (prefix[1] & 0xf6) === 0xf0)
    || (mimeType === 'audio/ogg' && startsWith(Buffer.from('OggS')))
    || ((mimeType === 'audio/wav' || mimeType === 'audio/x-wav') && startsWith(Buffer.from('RIFF')) && prefix.subarray(8, 12).equals(Buffer.from('WAVE')))
  ) : false

  if (!valid) throw new AppError(400, 'FILE_SIGNATURE_MISMATCH', 'The file contents do not match the declared file type')
}

module.exports = { limits, allowedTypes, validateUpload, verifyFileSignature }
