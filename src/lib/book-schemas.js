const { z } = require('zod')

const language = z.enum(['uz', 'en', 'ru'])
const uuid = z.string().uuid()
const slugSchema = z.string().trim().min(1).max(320).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)

// Fields shared by create and update. No defaults here: a PATCH must only touch the fields the client sent.
// Defaults applied to a partial schema would silently reset isPremium and clear author/category links.
const bookFields = {
  title: z.string().trim().min(1).max(300),
  subtitle: z.string().trim().max(300).optional().nullable(),
  slug: slugSchema.optional(),
  description: z.string().max(30000).optional().nullable(),
  language,
  isPremium: z.boolean(),
  authorIds: z.array(uuid).max(20),
  categoryIds: z.array(uuid).max(20),
  coverAssetId: uuid.optional().nullable(),
  contentAssetId: uuid.optional().nullable(),
}

const bookCreateInput = z.object({
  ...bookFields,
  isPremium: bookFields.isPremium.default(false),
  authorIds: bookFields.authorIds.default([]),
  categoryIds: bookFields.categoryIds.default([]),
})

const bookUpdateInput = z.object(bookFields).partial()

module.exports = { language, uuid, slugSchema, bookCreateInput, bookUpdateInput }
