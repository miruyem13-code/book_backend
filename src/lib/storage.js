const {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} = require('@aws-sdk/client-s3')
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner')
const { getConfig } = require('../config')
const { AppError } = require('./errors')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

// ---- Local disk driver (development) --------------------------------------------------------
// Same contract as the S3 functions below, so routes do not care which one is active. Uploads and
// downloads go through short-lived HMAC-signed URLs served by routes/storage-local.js.
const LOCAL_ROOT = path.resolve(__dirname, '..', '..', 'storage')
const isLocal = () => getConfig().isLocalStorage

function localPathFor(objectKey) {
  const full = path.resolve(LOCAL_ROOT, objectKey)
  if (!full.startsWith(LOCAL_ROOT + path.sep)) throw new AppError(400, 'INVALID_OBJECT_KEY', 'Invalid storage key')
  return full
}

function signLocal(op, assetId, exp) {
  return crypto.createHmac('sha256', getConfig().JWT_ACCESS_SECRET).update(`${op}:${assetId}:${exp}`).digest('hex')
}

function localUrl(op, assetId, expiresIn) {
  const exp = Math.floor(Date.now() / 1000) + expiresIn
  return `/api/v1/storage/${op}/${assetId}?exp=${exp}&sig=${signLocal(op, assetId, exp)}`
}

function verifyLocalSignature(op, assetId, exp, sig) {
  const expected = Buffer.from(signLocal(op, assetId, Number(exp)), 'hex')
  const actual = Buffer.from(String(sig || ''), 'hex')
  return Number(exp) > Date.now() / 1000 && actual.length === expected.length && crypto.timingSafeEqual(expected, actual)
}


let client

function getStorage() {
  const config = getConfig()
  if (!config.isStorageConfigured) {
    throw new AppError(503, 'STORAGE_NOT_CONFIGURED', 'Object storage is not configured')
  }
  if (!client) {
    client = new S3Client({
      region: config.S3_REGION,
      endpoint: config.S3_ENDPOINT,
      forcePathStyle: config.S3_FORCE_PATH_STYLE === 'true',
      credentials: { accessKeyId: config.S3_ACCESS_KEY_ID, secretAccessKey: config.S3_SECRET_ACCESS_KEY },
    })
  }
  return { client, bucket: config.S3_BUCKET }
}

async function createUploadUrl(asset, expiresIn = 300) {
  if (isLocal()) return { uploadUrl: localUrl('upload', asset.id, expiresIn), expiresIn }
  const storage = getStorage()
  const command = new PutObjectCommand({
    Bucket: storage.bucket,
    Key: asset.objectKey,
    ContentType: asset.mimeType,
    ContentLength: Number(asset.sizeBytes),
    Metadata: { 'asset-id': asset.id },
  })
  const uploadUrl = await getSignedUrl(storage.client, command, { expiresIn })
  return { uploadUrl, expiresIn }
}

async function createDownloadUrl(asset, expiresIn = 300) {
  if (isLocal()) return localUrl('file', asset.id, expiresIn)
  const storage = getStorage()
  const url = await getSignedUrl(storage.client, new GetObjectCommand({
    Bucket: storage.bucket,
    Key: asset.objectKey,
    ResponseContentType: asset.mimeType,
    ResponseContentDisposition: 'inline',
  }), { expiresIn })
  return url
}

async function inspectObject(asset) {
  if (isLocal()) {
    const file = localPathFor(asset.objectKey)
    const stat = await fs.promises.stat(file).catch(() => { const error = new Error('missing'); error.name = 'NotFound'; throw error })
    const handle = await fs.promises.open(file, 'r')
    try {
      const prefix = Buffer.alloc(16)
      const { bytesRead } = await handle.read(prefix, 0, 16, 0)
      return { size: stat.size, mimeType: asset.mimeType, prefix: prefix.subarray(0, bytesRead) }
    } finally { await handle.close() }
  }
  const storage = getStorage()
  const head = await storage.client.send(new HeadObjectCommand({ Bucket: storage.bucket, Key: asset.objectKey }))
  const range = await storage.client.send(new GetObjectCommand({
    Bucket: storage.bucket,
    Key: asset.objectKey,
    Range: 'bytes=0-15',
  }))
  const chunks = []
  for await (const chunk of range.Body) chunks.push(Buffer.from(chunk))
  const prefix = Buffer.concat(chunks).subarray(0, 16)
  return { size: head.ContentLength, mimeType: head.ContentType, prefix }
}

async function removeObject(objectKey) {
  if (isLocal()) { await fs.promises.rm(localPathFor(objectKey), { force: true }); return }
  const storage = getStorage()
  await storage.client.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: objectKey }))
}

async function getAudioMetadata(asset) {
  let metadata
  if (isLocal()) {
    const { parseFile } = await import('music-metadata')
    metadata = await parseFile(localPathFor(asset.objectKey))
  } else {
    const storage = getStorage()
    const object = await storage.client.send(new GetObjectCommand({ Bucket: storage.bucket, Key: asset.objectKey }))
    if (!object.Body) throw new AppError(422, 'AUDIO_METADATA_UNAVAILABLE', 'Audio metadata could not be read')
    const { parseStream } = await import('music-metadata')
    metadata = await parseStream(object.Body, { mimeType: asset.mimeType, size: Number(asset.sizeBytes) })
  }
  const durationSec = Math.ceil(metadata.format.duration || 0)
  if (!Number.isSafeInteger(durationSec) || durationSec < 1) {
    throw new AppError(422, 'AUDIO_DURATION_UNAVAILABLE', 'The audio duration could not be verified')
  }
  return {
    durationSec,
    bitrate: Number.isSafeInteger(Math.round(metadata.format.bitrate || 0)) ? Math.round(metadata.format.bitrate || 0) : null,
    codec: metadata.format.codec ? String(metadata.format.codec).slice(0, 40) : null,
  }
}

module.exports = { localPathFor, verifyLocalSignature, getStorage, createUploadUrl, createDownloadUrl, inspectObject, removeObject, getAudioMetadata }
