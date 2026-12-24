// Thin wrapper around the Baserow REST API. All requests go through the
// `/api/` path, which Nginx proxies to https://api.baserow.io in production
// (see nginx.conf) so the browser never has to deal with CORS.

// Baserow's row endpoints key fields as `field_<id>` rather than the bare
// field ID — this keeps every write operation addressed by field ID rather
// than by (renameable) field name.
export function fieldKey(fieldId) {
  return `field_${fieldId}`
}

export function toApiFields(fieldValuesByFieldId) {
  const payload = {}
  for (const [fieldId, value] of Object.entries(fieldValuesByFieldId)) {
    payload[fieldKey(fieldId)] = value
  }
  return payload
}

// Field types that are server-computed and rejected by the API if written to.
// (`link_row` used to be excluded here too, but Baserow's row-write API
// accepts an array of primary-field text values for link fields — matched
// against the linked table's rows — so it's safe to offer for mapping.)
export const UNMAPPABLE_FIELD_TYPES = new Set([
  'formula',
  'lookup',
  'count',
  'rollup',
  'created_on',
  'last_modified',
])

export function isMappableField(field) {
  return !UNMAPPABLE_FIELD_TYPES.has(field.type)
}

export function isLinkRowField(field) {
  return field.type === 'link_row'
}

function authHeaders(token) {
  return {
    Authorization: `Token ${token}`,
    'Content-Type': 'application/json',
  }
}

async function parseErrorMessage(response) {
  try {
    const body = await response.json()
    const detail = typeof body.detail === 'string' ? body.detail : body.detail && JSON.stringify(body.detail)
    return [body.error, detail].filter(Boolean).join(': ') || JSON.stringify(body)
  } catch {
    return response.statusText || `HTTP ${response.status}`
  }
}

// Baserow's default caps: 200 rows per page and 200 rows per batch write.
export const PAGE_SIZE = 200
export const BATCH_SIZE = 200
const MAX_CONCURRENT = 6
const MAX_RATE_LIMIT_RETRIES = 4

// Small semaphore so parallel paging never floods the server (or the proxy).
let active = 0
const waiting = []
async function withSlot(fn) {
  if (active >= MAX_CONCURRENT) await new Promise((resolve) => waiting.push(resolve))
  else active += 1
  try {
    return await fn()
  } finally {
    const next = waiting.shift()
    if (next) next()
    else active -= 1
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Every call goes through here. A 429 is always safe to repeat (the request
// was refused, not processed). Thrown errors carry `status`; no status means
// there was no answer at all, so a write may or may not have gone through.
async function request(token, path, { method = 'GET', body } = {}) {
  return withSlot(async () => {
    for (let attempt = 0; ; attempt += 1) {
      let response
      try {
        response = await fetch(`/api/database/${path}`, {
          method,
          headers: authHeaders(token),
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
      } catch (cause) {
        throw new Error(`No response from Baserow (${cause.message})`)
      }
      if (response.status === 429 && attempt < MAX_RATE_LIMIT_RETRIES) {
        const after = Number(response.headers?.get?.('Retry-After'))
        await sleep(after > 0 ? Math.min(after, 30) * 1000 : 500 * 2 ** attempt)
        continue
      }
      if (!response.ok) {
        const err = new Error(await parseErrorMessage(response))
        err.status = response.status
        throw err
      }
      return response.status === 204 ? null : response.json()
    }
  })
}

async function labelled(prefix, promise) {
  try {
    return await promise
  } catch (err) {
    err.message = `${prefix}: ${err.message}`
    throw err
  }
}

export function fetchTableFields(token, tableId) {
  return labelled('Failed to fetch fields', request(token, `fields/table/${tableId}/`))
}

// Lists every table the token has access to, across all databases. Unlike
// the single-table metadata endpoint, this one is explicitly documented as
// token-compatible — it's how a link_row field's `link_row_table_id` gets
// turned into a human-readable table name.
export function fetchAllTables(token) {
  return labelled('Failed to fetch tables', request(token, 'tables/all-tables/'))
}

// Reads page 1 to learn the row count, then the remaining pages in parallel.
// A self-hosted server configured with a smaller page limit answers 400 to
// size=200, in which case we drop to 100.
export async function fetchAllRows(token, tableId, { pageSize = PAGE_SIZE } = {}) {
  const page = (n, size) =>
    request(token, `rows/table/${tableId}/?page=${n}&size=${size}&user_field_names=false`)

  let size = pageSize
  let first
  try {
    first = await page(1, size)
  } catch (err) {
    if (err.status !== 400 || size <= 100) throw new Error(`Failed to fetch rows: ${err.message}`)
    size = 100
    first = await labelled('Failed to fetch rows', page(1, size))
  }
  const pages = Math.ceil((first.count || 0) / size)
  const rest = await labelled(
    'Failed to fetch rows',
    Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, i) => page(i + 2, size))),
  )
  // De-duplicate by ID: a row added or removed mid-read can shift the pages.
  const byId = new Map()
  for (const data of [first, ...rest]) for (const row of data.results) byId.set(row.id, row)
  return [...byId.values()]
}

// Row values are `{ [fieldId]: value }`, converted to the `field_<id>` keys
// Baserow expects.
const WRITERS = {
  create: {
    one: async (token, tableId, values) =>
      (await request(token, `rows/table/${tableId}/?user_field_names=false`, {
        method: 'POST',
        body: toApiFields(values),
      })).id,
    many: async (token, tableId, items) => {
      const data = await request(token, `rows/table/${tableId}/batch/?user_field_names=false`, {
        method: 'POST',
        body: { items: items.map(toApiFields) },
      })
      return data.items.map((row) => row.id)
    },
  },
  update: {
    one: async (token, tableId, { id, values }) => {
      await request(token, `rows/table/${tableId}/${id}/?user_field_names=false`, {
        method: 'PATCH',
        body: toApiFields(values),
      })
      return id
    },
    many: async (token, tableId, items) => {
      await request(token, `rows/table/${tableId}/batch/?user_field_names=false`, {
        method: 'PATCH',
        body: { items: items.map(({ id, values }) => ({ id, ...toApiFields(values) })) },
      })
      return items.map((item) => item.id)
    },
  },
  delete: {
    one: async (token, tableId, id) => {
      try {
        await request(token, `rows/table/${tableId}/${id}/`, { method: 'DELETE' })
      } catch (err) {
        // Already gone is the outcome we wanted.
        if (!/ERROR_ROW_DOES_NOT_EXIST/.test(err.message)) throw err
      }
      return id
    },
    many: async (token, tableId, ids) => {
      await request(token, `rows/table/${tableId}/batch-delete/`, { method: 'POST', body: { items: ids } })
      return ids
    },
  },
}

// The request was understood and refused, so nothing was written and it can
// be split to isolate the offending row (404/405 also covers servers without
// the batch endpoints). Anything else would just fail the same way again.
const SPLITTABLE = new Set([400, 404, 405, 413, 422])

async function writeChunk(token, tableId, type, items) {
  try {
    if (items.length === 1) return [{ ok: true, id: await WRITERS[type].one(token, tableId, items[0]) }]
    const ids = await WRITERS[type].many(token, tableId, items)
    return items.map((_, i) => ({ ok: true, id: ids[i] }))
  } catch (err) {
    if (items.length > 1 && SPLITTABLE.has(err.status)) {
      const mid = Math.ceil(items.length / 2)
      return [
        ...(await writeChunk(token, tableId, type, items.slice(0, mid))),
        ...(await writeChunk(token, tableId, type, items.slice(mid))),
      ]
    }
    // A create that got no answer (or a gateway error) may still have landed;
    // blindly repeating it could duplicate rows.
    const uncertain = type === 'create' && (!err.status || err.status >= 500)
    return items.map(() => ({ ok: false, error: err.message, uncertain }))
  }
}

// Writes any number of rows in batches. Baserow runs each batch in a single
// transaction, so a refused batch wrote nothing. Never throws: resolves to one
// `{ ok, id, error, uncertain }` per item, in order. `onChunk(start, end,
// results)` is called before (results undefined) and after each batch.
export async function writeRows(token, tableId, type, items, onChunk) {
  const out = []
  for (let start = 0; start < items.length; start += BATCH_SIZE) {
    const chunk = items.slice(start, start + BATCH_SIZE)
    onChunk?.(start, start + chunk.length)
    const results = await writeChunk(token, tableId, type, chunk)
    out.push(...results)
    onChunk?.(start, start + chunk.length, results)
  }
  return out
}
