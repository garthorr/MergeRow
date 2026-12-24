import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchAllRows, writeRows } from './baserow'
import { collectActions, runActions, toCsv, undoTable } from './commit'
import { applyChoices, buildAllDiffs, choiceId } from './sync'

// A tiny in-memory Baserow. `hook(method, path, body)` may return
// `{ status, error }` to refuse a call, or throw to simulate a dead network
// ('after' = the write lands but the answer is lost).
let tables, calls, hook, nextId
const FIELDS = {
  1: [{ id: 1, name: 'Email', type: 'email', primary: true }],
  2: [{ id: 2, name: 'Name', type: 'text', primary: true }],
  3: [{ id: 3, name: 'Name', type: 'text', primary: true }],
  9: [
    { id: 12, name: 'Contact', type: 'link_row', link_row_table_id: 1 },
    { id: 13, name: 'Unit', type: 'link_row', link_row_table_id: 2 },
    { id: 14, name: 'Position', type: 'link_row', link_row_table_id: 3 },
    { id: 16, name: 'Expires', type: 'date' },
  ],
}
const LINKS = { field_12: [1, 'field_1'], field_13: [2, 'field_2'], field_14: [3, 'field_3'] }
const link = (table, value) => {
  const field = `field_${table}`
  return { id: tables[table].find((r) => r[field] === value).id, value }
}
const store = (values) => {
  const row = { ...values }
  for (const [f, [t, pf]] of Object.entries(LINKS)) {
    if (row[f]) row[f] = row[f].map((id) => ({ id, value: tables[t].find((r) => r.id === id)[pf] }))
  }
  return row
}

beforeEach(() => {
  nextId = 100
  calls = []
  hook = () => null
  tables = {
    1: [{ id: 1, field_1: 'ann@x.org' }, { id: 2, field_1: 'bob@x.org' }],
    2: [{ id: 3, field_2: 'Pack 1' }, { id: 4, field_2: 'Pack 2' }],
    3: [{ id: 5, field_3: 'Leader' }, { id: 6, field_3: 'Chair' }],
    9: [],
  }
  vi.stubGlobal('fetch', async (url, { method, body: raw }) => {
    const [, kind, tableId, rest, query] = url.match(/database\/(\w+)\/table\/(\d+)\/([^?]*)\??(.*)/)
    const body = raw && JSON.parse(raw)
    const path = `${tableId}/${rest}`
    calls.push(`${method} ${path}`)
    const reply = (status, data) => ({ ok: status < 400, status, statusText: '', headers: new Map(), json: async () => data })
    const verdict = hook(method, path, body)
    if (verdict?.status) return reply(verdict.status, { error: verdict.error || 'ERROR' })
    if (verdict === 'before') throw new TypeError('network down')
    const rows = tables[tableId]
    const answer = () => {
      if (kind === 'fields') return FIELDS[tableId]
      if (method === 'GET') {
        const p = new URLSearchParams(query)
        const [n, size] = [Number(p.get('page')), Number(p.get('size'))]
        return { count: rows.length, results: rows.slice((n - 1) * size, n * size) }
      }
      const create = (v) => {
        const row = { id: (nextId += 1), ...store(v) }
        rows.push(row)
        return row
      }
      const patch = (id, v) => Object.assign(rows.find((r) => r.id === id), store(v))
      if (rest === 'batch/' && method === 'POST') return { items: body.items.map(create) }
      if (rest === 'batch/') return { items: body.items.map((v) => patch(v.id, v)) }
      if (rest === 'batch-delete/') return void (tables[tableId] = rows.filter((r) => !body.items.includes(r.id)))
      if (method === 'POST') return create(body)
      if (method === 'PATCH') return patch(Number(rest.slice(0, -1)), body)
      return void (tables[tableId] = rows.filter((r) => r.id !== Number(rest.slice(0, -1))))
    }
    const data = answer()
    if (verdict === 'after') throw new TypeError('connection lost')
    return reply(200, data ?? null)
  })
})
afterEach(() => vi.unstubAllGlobals())

const off = { enabled: false, tableId: '', fields: [], slots: {} }
const plan = {
  tables: {
    contacts: off, units: off, positions: off,
    assignments: {
      enabled: true, tableId: '9', fields: FIELDS[9],
      slots: { contact: '12', unit: '13', position: '14', regExpDate: '16' },
      autoCreate: { unit: true, position: true, contact: false },
    },
  },
}
const entity = (email, unitName, positionName, regExpDate = '1/31/2027') => ({
  key: `${email}|${unitName}|${positionName}`.toLowerCase(), email, unitName, positionName, regExpDate, contactName: email,
})
const baserow = (id, email, units, position, expires = '2027-01-31') => ({
  id, field_12: [link(1, email)], field_13: units.map((u) => link(2, u)), field_14: [link(3, position)], field_16: expires,
})
const actionsFor = (assignments) => {
  const units = [...new Set(assignments.map((a) => a.unitName))].map((u) => ({ key: u.toLowerCase(), name: u }))
  const base = buildAllDiffs({ entities: { units, assignments }, plan, baserowRowsByTable: { assignments: tables[9] } })
  const all = Object.fromEntries(base.assignments.map((r) => [choiceId('assignments', r), true]))
  return collectActions(plan, applyChoices(base, all))
}
const go = (actions, extra) => runActions({ token: 't', plan, actions, ...extra })
const statuses = (state) => Object.values(state).map((r) => r.status)

describe('runActions', () => {
  it('keeps every linked Unit when only the date changes', async () => {
    tables[9] = [baserow(50, 'ann@x.org', ['Pack 1', 'Pack 2'], 'Leader', '2026-01-31')]
    const actions = actionsFor([entity('ann@x.org', 'Pack 1', 'Leader')])
    expect(actions[0].payload).toEqual({ 16: '2027-01-31' })
    await go(actions)
    expect(tables[9][0]).toMatchObject({ field_13: [{ value: 'Pack 1' }, { value: 'Pack 2' }], field_16: '2027-01-31' })
  })

  it('batches creates and reports each row ID', async () => {
    const people = Array.from({ length: 450 }, (_, i) => ({ id: 1000 + i, field_1: `p${i}@x.org` }))
    tables[1].push(...people)
    const state = await go(actionsFor(people.map((p) => entity(p.field_1, 'Pack 1', 'Leader'))))
    expect(calls.filter((c) => c.startsWith('POST'))).toEqual(Array(3).fill('POST 9/batch/'))
    expect(tables[9].map((r) => r.id)).toEqual(Object.values(state).map((r) => r.id))
  })

  it('isolates the one row Baserow refuses and saves the rest', async () => {
    const people = Array.from({ length: 20 }, (_, i) => ({ id: 1000 + i, field_1: `p${i}@x.org` }))
    tables[1].push(...people)
    const bad = 1013
    hook = (m, p, body) =>
      m === 'POST' && (body.items || [body]).some((v) => v.field_12?.[0] === bad) ? { status: 400, error: 'ERROR_BAD' } : null
    const state = await go(actionsFor(people.map((p) => entity(p.field_1, 'Pack 1', 'Leader'))))
    expect(tables[9]).toHaveLength(19)
    expect(state[13]).toMatchObject({ status: 'error', error: 'ERROR_BAD', uncertain: false })
  })

  it('leaves the old role alone when the new one could not be added, then finishes on retry', async () => {
    tables[9] = [baserow(50, 'ann@x.org', ['Pack 1'], 'Leader')]
    const actions = actionsFor([entity('ann@x.org', 'Pack 1', 'Chair')])
    expect(actions.map((a) => a.type)).toEqual(['create', 'delete'])
    hook = (m, p) => (m === 'POST' && p.startsWith('9/') ? { status: 400 } : null)
    const first = await go(actions)
    expect(statuses(first)).toEqual(['error', 'error'])
    expect(tables[9].map((r) => r.id)).toEqual([50])

    hook = () => null
    expect(statuses(await go(actions, { results: first }))).toEqual(['success', 'success'])
    expect(tables[9].map((r) => r.field_14[0].value)).toEqual(['Chair'])
  })

  it('does not duplicate rows when a create landed but its answer was lost', async () => {
    const actions = actionsFor([entity('ann@x.org', 'Pack 1', 'Leader'), entity('bob@x.org', 'Pack 1', 'Leader')])
    hook = (m, p) => (m === 'POST' && p === '9/batch/' ? 'after' : null)
    const first = await go(actions)
    expect(statuses(first)).toEqual(['error', 'error'])
    hook = () => null
    expect(statuses(await go(actions, { results: first }))).toEqual(['success', 'success'])
    expect(tables[9]).toHaveLength(2)
  })

  it('finishes with an error per row when a linked table cannot be read', async () => {
    hook = (m, p) => (m === 'GET' && p.startsWith('1/') ? { status: 500 } : null)
    const state = await go(actionsFor([entity('ann@x.org', 'Pack 1', 'Leader')]))
    expect(state[0].status).toBe('error')
  })

  it('auto-creates a missing Unit once, but fails the row for an unknown contact', async () => {
    const state = await go(
      actionsFor([entity('ann@x.org', 'Pack 7', 'Leader'), entity('bob@x.org', 'pack 7', 'Leader'), entity('who@x.org', 'Pack 1', 'Leader')]),
    )
    expect(tables[2].filter((r) => r.field_2 === 'Pack 7' || r.field_2 === 'pack 7')).toHaveLength(1)
    expect(statuses(state)).toEqual(['success', 'success', 'error'])
    expect(state[2].error).toMatch(/"who@x.org" not found/)
  })
})

describe('API client', () => {
  it('reads every page, falling back when the server caps the page size', async () => {
    tables[1] = Array.from({ length: 450 }, (_, i) => ({ id: i + 1 }))
    expect(await fetchAllRows('t', 1)).toHaveLength(450)
    expect(calls).toHaveLength(3)
    const real = fetch
    vi.stubGlobal('fetch', (url, o) =>
      url.includes('size=200') ? { ok: false, status: 400, json: async () => ({ error: 'ERROR_PAGE_SIZE_LIMIT' }) } : real(url, o),
    )
    expect((await fetchAllRows('t', 1)).map((r) => r.id)).toEqual(tables[1].map((r) => r.id))
  })

  it('waits and repeats when rate limited', async () => {
    let refusals = 1
    hook = () => (refusals-- > 0 ? { status: 429 } : null)
    expect((await writeRows('t', 1, 'create', [{ 1: 'new@x.org' }]))[0].ok).toBe(true)
    expect(calls).toHaveLength(2)
  })

  it('treats deleting an already deleted row as done', async () => {
    hook = () => ({ status: 404, error: 'ERROR_ROW_DOES_NOT_EXIST' })
    expect((await writeRows('t', 9, 'delete', [1, 2])).map((r) => r.ok)).toEqual([true, true])
  })
})

it('undo file lists old values for updates and whole rows for deletes', () => {
  tables[9] = [baserow(50, 'ann@x.org', ['Pack 1', 'Pack 2'], 'Leader', '2026-01-31'), baserow(51, 'bob@x.org', ['Pack 1'], 'Chair')]
  const rows = undoTable(plan, actionsFor([entity('ann@x.org', 'Pack 1', 'Leader')]))
  expect(rows[1]).toEqual(['update', 'Contact Assignments', 50, 'ann@x.org', 'Expires', '2026-01-31', '2027-01-31'])
  expect(rows.slice(2).map((r) => [r[2], r[4], r[5]])).toEqual([
    [51, 'Contact', 'bob@x.org'], [51, 'Unit', 'Pack 1'], [51, 'Position', 'Chair'], [51, 'Expires', '2027-01-31'],
  ])
  expect(toCsv([['a,b', 'say "hi"', null]])).toBe('"a,b","say ""hi""",')
})
