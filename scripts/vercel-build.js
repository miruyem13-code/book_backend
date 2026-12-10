// Vercel build step: generate the Prisma client, and apply migrations for production only,
// so a preview build of an unmerged branch can never change the production database.
const { execSync } = require('node:child_process')

const run = (command, env = process.env) => execSync(command, { stdio: 'inherit', env })

run('npx prisma generate')

if (process.env.VERCEL_ENV === 'production') {
  const url = process.env.MIGRATE_DATABASE_URL
  if (!url) throw new Error('MIGRATE_DATABASE_URL is required for a production build')
  run('npx prisma migrate deploy', { ...process.env, DATABASE_URL: url })
}
