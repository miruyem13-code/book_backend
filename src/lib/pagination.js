const { z } = require('zod')

const paginationQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
})

function paginationArgs(query) {
  return { skip: (query.page - 1) * query.limit, take: query.limit }
}

function pageResult(items, total, query) {
  return {
    data: items,
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  }
}

module.exports = { paginationQuery, paginationArgs, pageResult }
