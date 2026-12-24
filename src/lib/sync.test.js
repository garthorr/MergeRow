import { describe, it, expect } from 'vitest'
import { applyChoices, autoMapSlots, buildAllDiffs, choiceId, makeBaserowKeyOf, selectionTotals } from './sync'
import { collectActions, previewCommit } from './commit'

describe('autoMapSlots', () => {
  it('maps Contacts by name, falls back to primary for the key, and never auto-maps Full Name', () => {
    const fields = [
      { id: 1, name: 'Email', type: 'email', primary: true },
      { id: 2, name: 'First Name', type: 'text' },
      { id: 3, name: 'Last Name', type: 'text' },
      { id: 5, name: 'Full Name', type: 'text' }, // present but must stay unmapped
    ]
    const map = autoMapSlots('contacts', fields)
    expect(map).toEqual({ email: '1', firstName: '2', lastName: '3' })
    expect('fullName' in map).toBe(false)
  })

  it('binds Assignment links and scalars, leaving an absent Program unmapped', () => {
    const fields = [
      { id: 11, name: 'Assignment ID', type: 'text', primary: true },
      { id: 12, name: 'Contact', type: 'link_row', link_row_table_id: 1 },
      { id: 13, name: 'Unit', type: 'link_row', link_row_table_id: 2 },
      { id: 14, name: 'Position', type: 'link_row', link_row_table_id: 3 },
      { id: 15, name: 'Direct Contact Leader', type: 'boolean' },
      { id: 16, name: 'Registration Expiration', type: 'date' },
    ]
    const map = autoMapSlots('assignments', fields)
    expect(map).toMatchObject({ contact: '12', unit: '13', position: '14', dcl: '15', regExpDate: '16' })
    expect('program' in map).toBe(false)
  })
})

describe('makeBaserowKeyOf', () => {
  const slots = { contact: '12', unit: '13', position: '14' }
  it('derives the assignment triple from link primary-field text', () => {
    const keyOf = makeBaserowKeyOf('assignments', slots)
    const row = {
      field_12: [{ value: 'jane@x.org' }],
      field_13: [{ value: 'Pack 0084' }],
      field_14: [{ value: 'Cubmaster' }],
    }
    expect(keyOf(row)).toBe('jane@x.org|pack 0084|cubmaster')
  })

  it('keys contacts by email|first last when merging is off', () => {
    const cslots = { email: '1', firstName: '2', lastName: '3' }
    const keyOf = makeBaserowKeyOf('contacts', cslots, { mergeByEmail: false })
    expect(keyOf({ field_1: 'H@x.org', field_2: 'Edward', field_3: 'Hart' })).toBe('h@x.org|edward hart')
  })
})

// ---- Shared fixtures for action/preview tests -------------------------------
const linkFields = [
  { id: 12, name: 'Contact', type: 'link_row', link_row_table_id: 1 },
  { id: 13, name: 'Unit', type: 'link_row', link_row_table_id: 2 },
  { id: 14, name: 'Position', type: 'link_row', link_row_table_id: 3 },
]
const off = { enabled: false, tableId: '', fields: [], slots: {} }
const planWith = (contactsDiff) => ({
  tables: {
    contacts: contactsDiff
      ? { enabled: true, tableId: '1', fields: [{ id: 1, name: 'Email', type: 'email', primary: true }], slots: { email: '1' } }
      : off,
    units: off,
    positions: off,
    assignments: {
      enabled: true, tableId: '9', fields: linkFields,
      slots: { contact: '12', unit: '13', position: '14' },
      autoCreate: { unit: true, position: true, contact: false },
    },
  },
})
const newAsg = (email, unit, pos) => ({
  category: 'new', include: true, markDelete: false,
  key: `${email}|${unit.toLowerCase()}|${pos.toLowerCase()}`,
  item: { label: `${unit} · ${pos}`, values: {}, entity: { email, unitName: unit, positionName: pos } },
})
const missingAsg = (email, unit, pos) => ({
  category: 'missing', include: false, markDelete: true,
  key: `${email}|${unit.toLowerCase()}|${pos.toLowerCase()}`,
  item: null, baserowRow: { id: 7, field_13: [{ value: unit }], field_14: [{ value: pos }] },
})

describe('collectActions role-change pairing', () => {
  it('labels a same-unit create+delete as old → new and keeps them adjacent', () => {
    const diffs = {
      assignments: [
        { ...newAsg('jane@x.org', 'Pack 0084', 'Committee Chair'), pairedWith: 'jane@x.org|pack 0084|scoutmaster' },
        { ...missingAsg('jane@x.org', 'Pack 0084', 'Scoutmaster'), pairedWith: 'jane@x.org|pack 0084|committee chair' },
        newAsg('bob@x.org', 'Troop 0042', 'Den Leader'),
      ],
    }
    const actions = collectActions(planWith(false), diffs)
    const labels = actions.map((a) => `${a.type}:${a.label}`)
    expect(labels[0]).toBe('create:jane@x.org: Scoutmaster → Committee Chair · Pack 0084 (add new role)')
    expect(labels[1]).toBe('delete:jane@x.org: Scoutmaster → Committee Chair · Pack 0084 (remove old role)')
    expect(actions[1].dependsOn).toBe(0)
    expect(labels[2]).toBe('create:bob@x.org: add Den Leader · Troop 0042')
  })
})

describe('buildAllDiffs scope annotation', () => {
  it('marks Missing assignments in vs out of the roster unit scope', () => {
    const entities = {
      contacts: [{ key: 'a@x.org', email: 'a@x.org', firstName: 'A', lastName: 'B', fullName: 'A B' }],
      units: [{ key: 'pack 0084', name: 'Pack 0084' }],
      positions: [{ key: 'cubmaster', name: 'Cubmaster' }],
      assignments: [
        { key: 'a@x.org|pack 0084|cubmaster', email: 'a@x.org', unitName: 'Pack 0084', positionName: 'Cubmaster', program: '', directContactLeader: 'NO', regExpDate: '' },
      ],
    }
    const plan = {
      tables: {
        contacts: off, units: off, positions: off,
        assignments: { enabled: true, tableId: '9', fields: linkFields, slots: { contact: '12', unit: '13', position: '14' }, autoCreate: {} },
      },
    }
    const link = (v) => [{ value: v }]
    const baserowRowsByTable = {
      assignments: [
        { id: 1, field_12: link('a@x.org'), field_13: link('Pack 0084'), field_14: link('Cubmaster') }, // matches roster -> unchanged
        { id: 2, field_12: link('a@x.org'), field_13: link('Pack 0084'), field_14: link('Den Leader') }, // missing, unit in scope
        { id: 3, field_12: link('a@x.org'), field_13: link('Club 1881'), field_14: link('Associate') }, // missing, unit out of scope
      ],
    }
    const diffs = buildAllDiffs({ entities, plan, baserowRowsByTable })
    const missing = diffs.assignments.filter((r) => r.category === 'missing')
    const byPos = Object.fromEntries(missing.map((r) => [r.key.split('|')[2], r.inScope]))
    expect(byPos['den leader']).toBe(true)
    expect(byPos['associate']).toBe(false)
  })
})

describe('previewCommit predictions', () => {
  it('flags assignments whose contact is absent with auto-create off', () => {
    const diffs = {
      contacts: [
        { category: 'unchanged', include: false, baserowRow: { id: 5, field_1: 'present@x.org' }, key: 'present@x.org', item: { label: 'present', values: {} } },
        { category: 'new', include: true, key: 'willcreate@x.org', item: { label: 'willcreate', values: {}, entity: { email: 'willcreate@x.org' } } },
      ],
      assignments: [
        newAsg('present@x.org', 'Pack 0084', 'Cubmaster'),
        newAsg('willcreate@x.org', 'Troop 0042', 'Scoutmaster'),
        newAsg('missing@x.org', 'Pack 0070', 'Den Leader'),
      ],
    }
    const preview = previewCommit(planWith(true), diffs)
    const asgStatus = preview.filter((p) => p.action.tableKey === 'assignments').map((p) => p.status)
    expect(asgStatus).toEqual(['ok', 'ok', 'fail'])
    const failed = preview.find((p) => p.status === 'fail')
    expect(failed.notes[0]).toMatch(/contact "missing@x.org" not found/)
  })
})

describe('selections', () => {
  const plan = planWith(false)
  const link = (v) => [{ value: v }]
  const asg = (unit, pos) => ({ key: `a@x.org|${unit}|${pos}`, email: 'a@x.org', contactName: 'Ann Lee', unitName: unit, positionName: pos })
  const row = (id, email, unit, pos) => ({ id, field_12: link(email), field_13: link(unit), field_14: link(pos) })
  const diff = (rows) =>
    buildAllDiffs({
      entities: { contacts: [], units: [{ key: 'pack 1' }], positions: [], assignments: [asg('pack 1', 'chair')] },
      plan,
      baserowRowsByTable: { assignments: rows },
    })
  const before = diff([row(1, 'a@x.org', 'pack 1', 'leader'), row(2, 'b@x.org', 'pack 9', 'leader'), row(3, '', 'pack 1', 'leader')])

  it('pairs a role change, leaves it unticked, and counts it once', () => {
    const [fresh] = before.assignments
    expect(fresh).toMatchObject({ category: 'new', include: false, pairedWith: 'a@x.org|pack 1|leader' })
    expect(selectionTotals(applyChoices(before, {})).roles).toEqual([0, 1])
    expect(collectActions(plan, applyChoices(before, {}))).toEqual([])
  })

  it('protects out-of-scope rows unless the roster is the full list, and never offers rows with no email', () => {
    const everything = Object.fromEntries(before.assignments.map((r) => [choiceId('assignments', r), true]))
    const marked = (opts) => applyChoices(before, everything, opts).assignments.filter((r) => r.markDelete).map((r) => r.baserowRow.id)
    expect(marked({ fullExport: false })).toEqual([1])
    expect(marked({ fullExport: true })).toEqual([1, 2])
  })

  it('keeps ticks across a refresh but drops one whose row changed category', () => {
    const ticks = Object.fromEntries(before.assignments.map((r) => [choiceId('assignments', r), true]))
    const after = diff([row(1, 'a@x.org', 'pack 1', 'leader'), row(8, 'a@x.org', 'pack 1', 'chair')]) // new role already added by someone
    const actions = collectActions(plan, applyChoices(after, ticks))
    expect(actions.map((a) => [a.type, a.row.baserowRow?.id])).toEqual([['delete', 1]])
  })
})

describe('columns missing from the roster', () => {
  it('does not propose blanking a field the CSV has no column for', () => {
    const plan = {
      tables: {
        contacts: { enabled: true, tableId: '1', fields: [{ id: 1, name: 'Email', type: 'email' }, { id: 2, name: 'First Name', type: 'text' }], slots: { email: '1', firstName: '2' } },
        units: off, positions: off, assignments: off,
      },
    }
    const args = {
      entities: { contacts: [{ key: 'a@x.org', email: 'a@x.org', firstName: '' }] },
      plan,
      baserowRowsByTable: { contacts: [{ id: 1, field_1: 'a@x.org', field_2: 'Ann' }] },
    }
    expect(buildAllDiffs({ ...args, roleByHeader: { Email: 'email' } }).contacts[0].category).toBe('unchanged')
    expect(buildAllDiffs({ ...args, roleByHeader: { Email: 'email', First: 'firstName' } }).contacts[0].category).toBe('changed')
  })
})
