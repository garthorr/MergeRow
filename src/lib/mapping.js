// Everything between "here are some table IDs and a CSV" and "ready to diff":
// picking tables by name, reading their schemas, merging saved mappings with
// auto-detected ones, and listing whatever still needs a human.

import { fetchAllTables, fetchTableFields, isLinkRowField, isMappableField } from './baserow'
import { norm } from './diff'
import { autoDetectRoles, ROLE_LABELS } from './normalize'
import { TABLE_LABELS, TABLE_ORDER, TABLE_SLOTS, autoMapSlots, enabledTableKeys } from './sync'

const TABLE_NAMES = {
  assignments: { exact: ['contact assignments', 'assignments'], hint: /assign/i },
  contacts: { exact: ['contacts', 'contact'], hint: /contact/i },
  units: { exact: ['units', 'unit'], hint: /unit/i },
  positions: { exact: ['positions', 'position'], hint: /position/i },
}

// Suggests a table per role: exact names first, then a loose match, never the
// same table twice (so "Contact Assignments" can't be taken for Contacts).
export function suggestTables(tables, current = {}) {
  const picked = Object.fromEntries(Object.entries(current).filter(([, id]) => id))
  const used = new Set(Object.values(picked))
  for (const matches of [
    (role, t) => TABLE_NAMES[role].exact.includes(norm(t.name)),
    (role, t) => TABLE_NAMES[role].hint.test(t.name),
  ]) {
    for (const role of Object.keys(TABLE_NAMES)) {
      if (picked[role]) continue
      const hit = tables.find((t) => !used.has(String(t.id)) && matches(role, t))
      if (!hit) continue
      picked[role] = String(hit.id)
      used.add(picked[role])
    }
  }
  return picked
}

// Saved column roles win for headers they know (including a deliberate
// "ignore"); auto-detection fills in only roles nothing else has claimed.
export function mergeRoles(headers, saved = {}) {
  const roles = {}
  for (const h of headers) if (h in saved) roles[h] = saved[h]
  const taken = new Set(Object.values(roles).filter(Boolean))
  const detected = autoDetectRoles(headers)
  for (const h of headers) {
    if (h in roles) continue
    const role = detected[h] || ''
    roles[h] = taken.has(role) ? '' : role
    if (roles[h]) taken.add(role)
  }
  return roles
}

const fits = (slot, field) =>
  slot.link ? isLinkRowField(field) : isMappableField(field) && !isLinkRowField(field)

// Keeps saved slot choices that still make sense for the table's current
// fields; auto-mapping fills the rest without reusing a field.
export function mergeSlots(tableKey, fields, saved = {}) {
  const slots = {}
  const dropped = []
  for (const slot of TABLE_SLOTS[tableKey]) {
    if (!(slot.key in saved)) continue
    const field = fields.find((f) => String(f.id) === String(saved[slot.key]))
    if (saved[slot.key] === '' || (field && fits(slot, field))) slots[slot.key] = saved[slot.key]
    else dropped.push(slot.label)
  }
  const used = new Set(Object.values(slots))
  for (const [key, fid] of Object.entries(autoMapSlots(tableKey, fields))) {
    if (!(key in slots) && !used.has(fid)) slots[key] = fid
  }
  return { slots, dropped }
}

// Reads every active table's schema (and the tables they link to) in
// parallel, each once. Returns per-table plan changes plus notes on saved
// mappings that no longer apply.
export async function connectTables(token, plan, knownTables = []) {
  const active = enabledTableKeys(plan)
  const cache = new Map()
  const fieldsOf = (id) => {
    if (!cache.has(String(id))) cache.set(String(id), fetchTableFields(token, id))
    return cache.get(String(id))
  }
  const [tables, updates] = await Promise.all([
    knownTables.length ? knownTables : fetchAllTables(token),
    Promise.all(
      active.map(async (tableKey) => {
        const t = plan.tables[tableKey]
        const fields = await fieldsOf(t.tableId)
        const linkedIds = [...new Set(fields.filter(isLinkRowField).map((f) => f.link_row_table_id))]
        const linked = await Promise.all(linkedIds.map(async (id) => [id, await fieldsOf(id)]))
        const primary = fields.find((f) => f.primary)
        const { slots, dropped } = mergeSlots(tableKey, fields, t.slots)
        return [
          tableKey,
          {
            fields,
            slots,
            connected: true,
            primaryFieldName: primary ? primary.name : '',
            linkedTableInfo: Object.fromEntries(
              linked.map(([id, lf]) => [id, { primaryFieldName: lf.find((f) => f.primary)?.name || 'primary field' }]),
            ),
          },
          dropped.map((label) => `${TABLE_LABELS[tableKey]}: the saved field for ${label} no longer exists, so check its mapping.`),
        ]
      }),
    ),
  ])
  const nameById = new Map(tables.map((t) => [t.id, t.name]))
  for (const [, changes] of updates) {
    for (const [id, info] of Object.entries(changes.linkedTableInfo)) info.name = nameById.get(Number(id)) || `Table ${id}`
  }
  return {
    tables,
    updates: Object.fromEntries(updates.map(([k, changes]) => [k, changes])),
    notes: updates.flatMap(([, , notes]) => notes),
  }
}

// What still needs attention before a review makes sense. `blocking` ones
// would produce a wrong diff; the rest are worth a glance.
export function mappingIssues({ plan, headers, roleByHeader, savedRoles = {}, notes = [] }) {
  const issues = notes.map((text) => ({ text }))
  const block = (text) => issues.push({ text, blocking: true })
  const active = TABLE_ORDER.filter((k) => enabledTableKeys(plan).includes(k) && plan.tables[k].connected)
  const roles = Object.values(roleByHeader).filter(Boolean)

  const needed = new Set()
  if (active.includes('contacts') || active.includes('assignments')) needed.add('email')
  if (active.includes('units') || active.includes('assignments')) needed.add('unit')
  if (active.includes('positions') || active.includes('assignments')) needed.add('position')
  // Every entity hangs off a row with an email, so it is always required.
  if (active.length) needed.add('email')
  for (const role of needed) if (!roles.includes(role)) block(`No roster column is set as ${ROLE_LABELS[role]}.`)

  for (const role of new Set(roles)) {
    const cols = headers.filter((h) => roleByHeader[h] === role)
    if (cols.length > 1) block(`${cols.join(' and ')} are both set as ${ROLE_LABELS[role]}. Pick one.`)
  }
  for (const tableKey of active) {
    const t = plan.tables[tableKey]
    for (const slot of TABLE_SLOTS[tableKey]) {
      if (slot.isKey && !t.slots[slot.key]) block(`${TABLE_LABELS[tableKey]}: ${slot.label} isn't mapped to a field.`)
    }
  }
  const seen = new Map()
  for (const tableKey of active) {
    const id = plan.tables[tableKey].tableId
    if (seen.has(id)) block(`${TABLE_LABELS[seen.get(id)]} and ${TABLE_LABELS[tableKey]} are set to the same table.`)
    seen.set(id, tableKey)
  }
  if (active.includes('assignments')) {
    const t = plan.tables.assignments
    for (const [slot, role] of [['contact', 'contacts'], ['unit', 'units'], ['position', 'positions']]) {
      const field = t.fields.find((f) => String(f.id) === String(t.slots[slot]))
      if (field && active.includes(role) && String(field.link_row_table_id) !== String(plan.tables[role].tableId)) {
        block(`Contact Assignments' "${field.name}" links to a different table than the one chosen for ${TABLE_LABELS[role]}.`)
      }
    }
  }

  const known = Object.keys(savedRoles).length > 0
  if (known) {
    for (const h of headers) if (!(h in savedRoles) && !roleByHeader[h]) issues.push({ text: `New column "${h}" isn't used.` })
  }
  for (const [h, role] of Object.entries(savedRoles)) {
    if (role && !headers.includes(h) && !roles.includes(role) && !needed.has(role)) {
      issues.push({ text: `"${h}" isn't in this file, so ${ROLE_LABELS[role] || role} will be left as it is in Baserow.` })
    }
  }
  return issues
}
