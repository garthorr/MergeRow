import { describe, expect, it } from 'vitest'
import { mappingIssues, mergeRoles, mergeSlots, suggestTables } from './mapping'

describe('suggestTables', () => {
  const tables = [{ id: 40, name: 'Contact Assignments' }, { id: 10, name: 'Contacts' }, { id: 20, name: 'Unit list' }, { id: 30, name: 'Positions' }]
  it('is not fooled by "Contact Assignments" being listed before "Contacts"', () => {
    expect(suggestTables(tables)).toEqual({ assignments: '40', contacts: '10', units: '20', positions: '30' })
  })
  it('never offers one table for two roles, and keeps existing choices', () => {
    expect(suggestTables([tables[0]])).toEqual({ assignments: '40' })
    expect(suggestTables(tables, { contacts: '99' }).contacts).toBe('99')
  })
})

describe('mergeRoles', () => {
  it('keeps saved roles, including "ignore", and auto-detects the rest', () => {
    const saved = { Email: '', 'Work Email': 'email', Unit: 'unit', Gone: 'district' }
    expect(mergeRoles(['Email', 'Work Email', 'Unit', 'Position', 'Notes'], saved)).toEqual({
      Email: '', 'Work Email': 'email', Unit: 'unit', Position: 'position', Notes: '',
    })
  })
})

it('mergeSlots drops saved fields that no longer exist and re-detects them', () => {
  const fields = [{ id: 1, name: 'Email', type: 'email', primary: true }, { id: 7, name: 'First Name', type: 'text' }]
  expect(mergeSlots('contacts', fields, { email: '1', firstName: '2', lastName: '' })).toEqual({
    slots: { email: '1', firstName: '7', lastName: '' },
    dropped: ['First Name'],
  })
})

describe('mappingIssues', () => {
  const table = (tableId, slots, fields = []) => ({ enabled: true, connected: true, tableId, slots, fields })
  const link = (id, name, to) => ({ id, name, type: 'link_row', link_row_table_id: to })
  const plan = {
    tables: {
      contacts: table('10', { email: '1' }),
      units: table('20', { name: '2' }),
      positions: table('30', { name: '3' }),
      assignments: table('40', { contact: '4', unit: '5', position: '6' }, [link(4, 'Contact', 10), link(5, 'Unit', 20), link(6, 'Position', 30)]),
    },
  }
  const roleByHeader = { Email: 'email', Unit: 'unit', Position: 'position' }
  const check = (over) => mappingIssues({ plan, headers: Object.keys(over.roleByHeader || roleByHeader), roleByHeader, savedRoles: roleByHeader, ...over })

  it('is silent when a saved setup still fits', () => expect(check({})).toEqual([]))

  it('blocks on a missing key column or a link to the wrong table', () => {
    expect(check({ roleByHeader: { Email: 'email', Unit: 'unit' } })[0]).toMatchObject({ blocking: true })
    const wrong = { tables: { ...plan.tables, contacts: table('11', { email: '1' }) } }
    expect(check({ plan: wrong })[0].text).toMatch(/different table/)
  })

  it('mentions new and vanished columns without blocking', () => {
    const issues = check({ roleByHeader: { ...roleByHeader, Notes: '' }, savedRoles: { ...roleByHeader, Expires: 'regExpDate' } })
    expect(issues.map((i) => Boolean(i.blocking))).toEqual([false, false])
  })
})
