// Creates the private media bucket in the configured S3-compatible store.
// Safe to run repeatedly. Usage: npm run storage:init
require('dotenv').config()
const { CreateBucketCommand, HeadBucketCommand, S3Client } = require('@aws-sdk/client-s3')

async function main() {
  const bucket = process.env.S3_BUCKET
  if (!bucket || !process.env.S3_ENDPOINT) {
    throw new Error('S3_BUCKET and S3_ENDPOINT must be set in .env')
  }
  const client = new S3Client({
    region: process.env.S3_REGION || 'us-east-1',
    endpoint: process.env.S3_ENDPOINT,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
    credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY },
  })
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }))
    console.log(`Bucket "${bucket}" already exists.`)
  } catch (error) {
    if (error?.$metadata?.httpStatusCode !== 404 && error?.name !== 'NotFound' && error?.name !== 'NoSuchBucket') throw error
    await client.send(new CreateBucketCommand({ Bucket: bucket }))
    console.log(`Created private bucket "${bucket}".`)
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
