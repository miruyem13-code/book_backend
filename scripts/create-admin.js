// Creates or promotes an administrator account directly in the database.
// The API never exposes an admin bootstrap endpoint, by design.
// Usage: ADMIN_PASSWORD='...' [ADMIN_ROLE=SUPERADMIN] node scripts/create-admin.js admin@example.com "Admin Name"
// ADMIN_ROLE defaults to ADMIN. Allowed values: ADMIN, SUPERADMIN.
require('dotenv').config()
const bcrypt = require('bcryptjs')
const { PrismaClient } = require('@prisma/client')

const prisma = new PrismaClient()

async function main() {
  const [email, name = 'Administrator'] = process.argv.slice(2)
  const password = process.env.ADMIN_PASSWORD
  if (!email || !password || password.length < 10) {
    throw new Error('Usage: ADMIN_PASSWORD (min 10 chars) node scripts/create-admin.js <email> [name]')
  }
  const roleCode = (process.env.ADMIN_ROLE || 'ADMIN').toUpperCase()
  if (!['ADMIN', 'SUPERADMIN'].includes(roleCode)) throw new Error('ADMIN_ROLE must be ADMIN or SUPERADMIN')
  const role = await prisma.role.findUnique({ where: { code: roleCode } })
  if (!role) throw new Error(`${roleCode} role is missing. Run npm run db:seed first.`)
  const normalizedEmail = email.trim().toLowerCase()
  const passwordHash = await bcrypt.hash(password, 12)
  const user = await prisma.user.upsert({
    where: { email: normalizedEmail },
    create: { email: normalizedEmail, name, passwordHash, roleId: role.id, emailVerifiedAt: new Date() },
    update: { roleId: role.id, isActive: true, emailVerifiedAt: new Date(), passwordHash },
    select: { id: true, email: true },
  })
  console.log(`${roleCode} ready: ${user.email} (${user.id})`)
}

main()
  .catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
