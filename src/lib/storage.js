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
  const storage = getStorage()
  await storage.client.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: objectKey }))
}

async function getAudioMetadata(asset) {
  const storage = getStorage()
  const object = await storage.client.send(new GetObjectCommand({ Bucket: storage.bucket, Key: asset.objectKey }))
  if (!object.Body) throw new AppError(422, 'AUDIO_METADATA_UNAVAILABLE', 'Audio metadata could not be read')
  const { parseStream } = await import('music-metadata')
  const metadata = await parseStream(object.Body, { mimeType: asset.mimeType, size: Number(asset.sizeBytes) })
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

module.exports = { getStorage, createUploadUrl, createDownloadUrl, inspectObject, removeObject, getAudioMetadata }
