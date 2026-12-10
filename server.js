require('dotenv').config()

const { createApp } = require('./src/app')
const { getConfig } = require('./src/config')
const { prisma } = require('./src/db')

async function startServer() {
  const config = getConfig()
  await prisma.$connect()
  const app = createApp()
  const server = app.listen(config.PORT, () => {
    console.info(`Kitobxona API listening on port ${config.PORT}`)
  })

  let closing = false
  const shutdown = (signal) => {
    if (closing) return
    closing = true
    console.info(`Received ${signal}; closing API server`)
    server.close(async (error) => {
      try {
        await prisma.$disconnect()
        if (error) {
          console.error('HTTP server shutdown failed')
          process.exitCode = 1
        }
      } catch {
        console.error('Database shutdown failed')
        process.exitCode = 1
      }
    })
  }
  process.once('SIGINT', () => shutdown('SIGINT'))
  process.once('SIGTERM', () => shutdown('SIGTERM'))
  return server
}

if (require.main === module) {
  startServer().catch(() => {
    console.error('Kitobxona API failed to start. Check required environment variables and database connectivity.')
    process.exitCode = 1
  })
}

module.exports = { startServer }
