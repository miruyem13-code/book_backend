const { bookCreateInput, bookUpdateInput } = require('../src/lib/book-schemas')

const AUTHOR_ID = '11111111-1111-4111-8111-111111111111'

describe('book admin schemas', () => {
  test('create applies safe defaults for premium flag and relations', () => {
    const parsed = bookCreateInput.parse({ title: 'Lamp', language: 'en' })
    expect(parsed.isPremium).toBe(false)
    expect(parsed.authorIds).toEqual([])
    expect(parsed.categoryIds).toEqual([])
  })

  test('partial update never injects defaults that would reset existing book data', () => {
    // Publishing sends only { status }. It must not turn a premium book free or clear its authors.
    const parsed = bookUpdateInput.parse({})
    expect(parsed).toEqual({})
    expect(bookUpdateInput.parse({ status: undefined })).not.toHaveProperty('isPremium')
    expect(bookUpdateInput.parse({ title: 'New' })).not.toHaveProperty('authorIds')
  })

  test('partial update keeps explicitly sent values, including false and empty lists', () => {
    expect(bookUpdateInput.parse({ isPremium: false })).toEqual({ isPremium: false })
    expect(bookUpdateInput.parse({ authorIds: [] })).toEqual({ authorIds: [] })
    expect(bookUpdateInput.parse({ authorIds: [AUTHOR_ID] })).toEqual({ authorIds: [AUTHOR_ID] })
  })

  test('rejects invalid values on update', () => {
    expect(bookUpdateInput.safeParse({ language: 'de' }).success).toBe(false)
    expect(bookUpdateInput.safeParse({ authorIds: ['not-a-uuid'] }).success).toBe(false)
  })
})
