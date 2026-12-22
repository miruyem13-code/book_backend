// Development-only file endpoints for STORAGE_DRIVER=local. Access is by short-lived HMAC-signed
// URLs issued by lib/storage.js; nothing here is mounted in production.
const { Router } = require('express')
const fs = require('node:fs')
const path = require('node:path')
const { pipeline } = require('node:stream/promises')
const { prisma } = require('../db')
const { AppError } = require('../lib/errors')
const { localPathFor, verifyLocalSignature } = require('../lib/storage')

const router = Router()
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function loadAsset(op, req) {
  const { assetId } = req.params
  if (!uuidRe.test(assetId) || !verifyLocalSignature(op, assetId, req.query.exp, req.query.sig)) {
    throw new AppError(403, 'INVALID_SIGNATURE', 'The link is invalid or has expired')
  }
  const asset = await prisma.mediaAsset.findUnique({ where: { id: assetId } })
  if (!asset) throw new AppError(404, 'ASSET_NOT_FOUND', 'File not found')
  return asset
}

router.put('/upload/:assetId', async (req, res) => {
  const asset = await loadAsset('upload', req)
  if (asset.status !== 'PENDING') throw new AppError(409, 'UPLOAD_NOT_PENDING', 'This upload is no longer pending')
  if ((req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== asset.mimeType) {
    throw new AppError(400, 'UPLOAD_METADATA_MISMATCH', 'Content-Type does not match the declared file type')
  }
  const target = localPathFor(asset.objectKey)
  await fs.promises.mkdir(path.dirname(target), { recursive: true })
  const tmp = `${target}.part`
  let received = 0
  const limit = Number(asset.sizeBytes)
  req.on('data', (chunk) => { received += chunk.length; if (received > limit) req.destroy() })
  try {
    await pipeline(req, fs.createWriteStream(tmp))
    if (received !== limit) throw new AppError(400, 'UPLOAD_METADATA_MISMATCH', 'The uploaded file does not match the declared size')
    await fs.promises.rename(tmp, target)
  } catch (error) {
    await fs.promises.rm(tmp, { force: true })
    throw error instanceof AppError ? error : new AppError(400, 'UPLOAD_FAILED', 'The upload was interrupted')
  }
  return res.status(200).end()
})

router.get('/file/:assetId', async (req, res) => {
  const asset = await loadAsset('file', req)
  const file = localPathFor(asset.objectKey)
  res.setHeader('Content-Type', asset.mimeType)
  res.setHeader('Content-Disposition', 'inline')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  // sendFile handles Range requests, which audio seeking and PDF loading rely on.
  return res.sendFile(file, { headers: { 'Cache-Control': 'private, max-age=300' } }, (error) => {
    if (error && !res.headersSent) res.status(404).json({ error: { code: 'FILE_NOT_FOUND', message: 'File not found' } })
  })
})

module.exports = router
