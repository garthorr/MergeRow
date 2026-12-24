// Plan/diff glue between the normalized roster entities and the 1–4 Baserow
// tables: each table's slot schema, slot↔field auto-mapping, the per-table
// diffs, and the user's selections layered on top. Writing lives in commit.js.

import { fieldKey, isLinkRowField, isMappableField } from './baserow'
import { buildTableDiff, norm } from './diff'

export const TABLE_ORDER = ['contacts', 'units', 'positions', 'assignments']

export const TABLE_LABELS = {
  contacts: 'Contacts',
  units: 'Units',
  positions: 'Positions',
  assignments: 'Contact Assignments',
}

// Each table's logical slots. `isKey` slots drive identity (and are excluded
// from Changed detection — a differing key is a different row). `link` slots
// are single-value relationships resolved by name at commit time.
export const TABLE_SLOTS = {
  contacts: [
    { key: 'email', label: 'Email (key)', isKey: true, synonyms: ['email', 'e-mail'] },
    { key: 'firstName', label: 'First Name', synonyms: ['first name', 'first'] },
    { key: 'lastName', label: 'Last Name', synonyms: ['last name', 'last'] },
    { key: 'middleName', label: 'Middle Name', optional: true, synonyms: ['middle name', 'middle'] },
    // Not auto-mapped: the live Contacts "Full Name" is a "Last, First" display
    // field (often a formula); composing "First Middle Last" into it would flag
    // every contact as Changed and clobber the format. Email is the key, so this
    // is opt-in only — map it by hand if you really want to write it.
    { key: 'fullName', label: 'Full / display Name', optional: true, noAuto: true, synonyms: ['full name'] },
  ],
  units: [
    { key: 'name', label: 'Unit Name (key)', isKey: true, synonyms: ['name', 'unit'] },
    { key: 'charteredOrg', label: 'Chartered Org', synonyms: ['chartered org', 'chartered organization', 'chartered org name'] },
    { key: 'district', label: 'District', synonyms: ['district'] },
  ],
  positions: [{ key: 'name', label: 'Position Name (key)', isKey: true, synonyms: ['name', 'position'] }],
  assignments: [
    { key: 'contact', label: 'Contact (link)', link: true, isKey: true, synonyms: ['contact', 'contacts'] },
    { key: 'unit', label: 'Unit (link)', link: true, isKey: true, synonyms: ['unit', 'units'] },
    { key: 'position', label: 'Position (link)', link: true, isKey: true, synonyms: ['position', 'positions'] },
    { key: 'program', label: 'Program', synonyms: ['program'] },
    { key: 'dcl', label: 'Direct Contact Leader', synonyms: ['direct contact leader', 'direct contact'] },
    {
      key: 'regExpDate',
      label: 'Registration Expiration Date',
      synonyms: ['registration expiration date', 'registration expiration', 'expiration'],
    },
  ],
}

// Best-effort slot -> field mapping by name; key slots fall back to the
// table's primary field, link slots only ever bind to link_row fields.
export function autoMapSlots(tableKey, fields) {
  const slots = TABLE_SLOTS[tableKey]
  const primary = fields.find((f) => f.primary)
  const used = new Set()
  const map = {}
  for (const slot of slots) {
    if (slot.noAuto) continue
    let field = null
    if (slot.link) {
      const links = fields.filter((f) => isLinkRowField(f) && !used.has(f.id))
      field = links.find((f) => slot.synonyms.includes(norm(f.name))) || null
    } else {
      const cands = fields.filter(
        (f) => !used.has(f.id) && isMappableField(f) && !isLinkRowField(f),
      )
      field = cands.find((f) => slot.synonyms.includes(norm(f.name))) || null
      if (!field && slot.isKey && primary && !used.has(primary.id)) field = primary
    }
    if (field) {
      map[slot.key] = String(field.id)
      used.add(field.id)
    }
  }
  return map
}

// Which roster column(s) feed each slot. A slot whose columns are absent from
// the CSV is left out of the diff entirely: "this file doesn't say" must never
// be read as "blank this field on every row".
const SLOT_ROLES = {
  contacts: { firstName: ['firstName'], lastName: ['lastName'], middleName: ['middleName'], fullName: ['firstName', 'lastName'] },
  units: { charteredOrg: ['charteredOrg'], district: ['district'] },
  positions: {},
  assignments: { program: ['program'], dcl: ['directContactLeader'], regExpDate: ['regExpDate'] },
}

export function slotsInRoster(tableKey, slotMap, roleByHeader) {
  const roles = new Set(Object.values(roleByHeader))
  return Object.fromEntries(
    Object.entries(slotMap).filter(([slot]) => {
      const needs = SLOT_ROLES[tableKey][slot]
      return !needs || needs.some((r) => roles.has(r))
    }),
  )
}

function slotValueForEntity(tableKey, slotKey, entity) {
  if (tableKey === 'contacts') {
    return {
      email: entity.email,
      firstName: entity.firstName,
      lastName: entity.lastName,
      middleName: entity.middleName,
      fullName: entity.fullName,
    }[slotKey]
  }
  if (tableKey === 'units') {
    return { name: entity.name, charteredOrg: entity.charteredOrg, district: entity.district }[slotKey]
  }
  if (tableKey === 'positions') {
    return { name: entity.name }[slotKey]
  }
  // assignments
  return {
    contact: entity.email,
    unit: entity.unitName,
    position: entity.positionName,
    program: entity.program,
    dcl: entity.directContactLeader,
    regExpDate: entity.regExpDate,
  }[slotKey]
}

function itemLabel(tableKey, entity) {
  if (tableKey === 'contacts') return entity.fullName || entity.email
  if (tableKey === 'units') return entity.name
  if (tableKey === 'positions') return entity.name
  return `${entity.unitName || '(district)'} · ${entity.positionName}`
}

// Projects entities into diff "items": `values` keyed by Baserow field ID,
// with link slots carrying a single-element name array ([] when blank, e.g. a
// district-level assignment with no Unit).
export function buildItems(tableKey, entities, slotMap) {
  const slots = TABLE_SLOTS[tableKey]
  return entities.map((entity) => {
    const values = {}
    for (const slot of slots) {
      const fid = slotMap[slot.key]
      if (!fid) continue
      const raw = slotValueForEntity(tableKey, slot.key, entity)
      if (slot.link) {
        const name = String(raw || '').trim()
        values[fid] = name ? [name] : []
      } else {
        values[fid] = raw
      }
    }
    return { key: entity.key, label: itemLabel(tableKey, entity), values, entity }
  })
}

export function compareFieldIds(tableKey, slotMap) {
  return TABLE_SLOTS[tableKey].filter((s) => !s.isKey).map((s) => slotMap[s.key]).filter(Boolean)
}

function linkValue(row, fid) {
  if (!fid) return ''
  const arr = row[fieldKey(fid)]
  if (Array.isArray(arr) && arr.length) {
    const v = arr[0]
    return norm(v && typeof v === 'object' ? v.value : v)
  }
  return ''
}

// Derives the same key the entity uses, from a Baserow row. For assignments
// this reads the three link fields' primary-field text (Contact link's text is
// the contact's Email — its Baserow primary field), matching the synthesized
// `email | unit | position` triple. When merging is off, contacts key on
// `email | first last` so same-email rows stay distinct on both sides.
export function makeBaserowKeyOf(tableKey, slotMap, { mergeByEmail = true } = {}) {
  if (tableKey === 'assignments') {
    const { contact, unit, position } = slotMap
    return (row) =>
      `${linkValue(row, contact)}|${linkValue(row, unit)}|${linkValue(row, position)}`
  }
  if (tableKey === 'contacts' && !mergeByEmail) {
    const { email, firstName, lastName } = slotMap
    const v = (row, fid) => norm(fid ? row[fieldKey(fid)] : '')
    return (row) => `${v(row, email)}|${norm(`${v(row, firstName)} ${v(row, lastName)}`)}`
  }
  const keySlot = TABLE_SLOTS[tableKey].find((s) => s.isKey)
  const fid = slotMap[keySlot.key]
  return (row) => norm(fid ? row[fieldKey(fid)] : '')
}

export function enabledTableKeys(plan) {
  return TABLE_ORDER.filter((k) => {
    const t = plan.tables[k]
    return t && t.enabled && t.tableId
  })
}

// The roster's coverage, used to mark which Missing rows are "in scope" — i.e.
// genuinely removed from something the roster covers — versus untouched
// territory (a unit/contact/position the roster never mentions). A partial
// export shouldn't propose deleting the latter.
export function rosterScope(entities) {
  return {
    units: new Set((entities.units || []).map((u) => u.key)),
    positions: new Set((entities.positions || []).map((p) => p.key)),
    emails: new Set((entities.contacts || []).map((c) => c.key.split('|')[0])),
    hasDistrict: (entities.assignments || []).some((a) => a.key.split('|')[1] === ''),
  }
}

function missingInScope(tableKey, row, scope) {
  if (tableKey === 'assignments') {
    const unitKey = row.key.split('|')[1]
    return unitKey ? scope.units.has(unitKey) : scope.hasDistrict
  }
  if (tableKey === 'units') return scope.units.has(row.key)
  if (tableKey === 'positions') return scope.positions.has(row.key)
  if (tableKey === 'contacts') return scope.emails.has(row.key.split('|')[0])
  return true
}

// Display text for a diff row, whichever side (roster / Baserow) it came from.
const linkText = (row, fid) => {
  const v = fid && row ? row[fieldKey(fid)] : null
  return Array.isArray(v) && v[0] ? v[0].value || '' : ''
}

export function assignmentDisplay(table, row) {
  if (row.item) {
    const { unitName, positionName } = row.item.entity
    return { unit: unitName || '(district)', position: positionName }
  }
  return {
    unit: linkText(row.baserowRow, table.slots.unit) || '(district)',
    position: linkText(row.baserowRow, table.slots.position),
  }
}

export function rowTitle(tableKey, table, row) {
  if (tableKey === 'assignments') {
    const d = assignmentDisplay(table, row)
    return `${d.position} · ${d.unit}`
  }
  if (row.item) return row.item.label
  const cell = (slot) => String((table.slots[slot] && row.baserowRow[fieldKey(table.slots[slot])]) || '').trim()
  if (tableKey === 'contacts') return `${cell('firstName')} ${cell('lastName')}`.trim() || cell('email') || row.key
  return cell('name') || row.key || '(blank name)'
}

// email -> display name, preferring the roster's spelling.
export function personNames(plan, diffs) {
  const names = new Map()
  for (const row of diffs.assignments || []) {
    const name = row.item?.entity.contactName
    if (name) names.set(row.key.split('|')[0], name)
  }
  for (const row of diffs.contacts || []) {
    const email = row.key.split('|')[0]
    if (!names.has(email)) names.set(email, rowTitle('contacts', plan.tables.contacts, row))
  }
  return names
}

// A role change is delete(old) + create(new) for one person in one unit. Link
// the two rows so they read — and are ticked — as a single decision. Because
// accepting it deletes a row, neither half is selected until the user says so.
function pairRoleChanges(table, rows) {
  const groups = new Map()
  for (const row of rows) {
    if (row.category !== 'new' && row.category !== 'missing') continue
    const [email, unit] = row.key.split('|')
    if (!email) continue
    const g = `${email}|${unit}`
    if (!groups.has(g)) groups.set(g, { new: [], missing: [] })
    groups.get(g)[row.category].push(row)
  }
  const byPosition = (a, b) =>
    assignmentDisplay(table, a).position.localeCompare(assignmentDisplay(table, b).position)
  for (const g of groups.values()) {
    g.new.sort(byPosition)
    g.missing.sort(byPosition)
    for (let i = 0; i < Math.min(g.new.length, g.missing.length); i += 1) {
      g.new[i].pairedWith = g.missing[i].key
      g.missing[i].pairedWith = g.new[i].key
      g.new[i].include = false
    }
  }
}

export function buildAllDiffs({ entities, plan, baserowRowsByTable, mergeByEmail = true, roleByHeader }) {
  const diffs = {}
  const scope = rosterScope(entities)
  for (const tableKey of enabledTableKeys(plan)) {
    const t = plan.tables[tableKey]
    const slots = roleByHeader ? slotsInRoster(tableKey, t.slots, roleByHeader) : t.slots
    const rows = buildTableDiff({
      items: buildItems(tableKey, entities[tableKey] || [], slots),
      baserowRows: baserowRowsByTable[tableKey] || [],
      baserowKeyOf: makeBaserowKeyOf(tableKey, t.slots, { mergeByEmail }),
      compareFieldIds: compareFieldIds(tableKey, slots),
      fields: t.fields,
    })
    for (const row of rows) {
      if (row.category === 'missing') row.inScope = missingInScope(tableKey, row, scope)
    }
    if (tableKey === 'assignments') pairRoleChanges(t, rows)
    diffs[tableKey] = rows
  }
  return diffs
}

// ---- Selections -------------------------------------------------------------
// The user's ticks are kept apart from the diff, keyed by table + category +
// row key, so they survive a refresh. If a row changes category (say, someone
// already added it in Baserow) the old tick simply no longer applies.

export const choiceId = (tableKey, row) => `${tableKey}|${row.category}|${row.key}`

export function applyChoices(diffs, choices, { fullExport = false } = {}) {
  const out = {}
  for (const [tableKey, rows] of Object.entries(diffs)) {
    out[tableKey] = rows.map((row) => {
      const choice = choices[choiceId(tableKey, row)]
      if (row.category === 'missing') {
        // A Baserow row with no email/name can't be looked up in the roster,
        // so its absence proves nothing — never offer it for deletion.
        const hasKey = row.key.split('|')[0] !== ''
        const deletable = hasKey && (fullExport || row.inScope !== false)
        return { ...row, deletable, markDelete: deletable && choice === true }
      }
      if (row.category === 'unchanged' || choice === undefined) return row
      return { ...row, include: choice }
    })
  }
  return out
}

// Which of the three bulk groups a row belongs to (null: nothing to decide).
export function rowGroup(row) {
  if (row.pairedWith) return 'roles'
  if (row.category === 'missing') return row.deletable ? 'removals' : null
  return row.category === 'unchanged' ? null : 'edits'
}

// Selected / total per group; a role change counts once.
export function selectionTotals(diffs) {
  const totals = { edits: [0, 0], roles: [0, 0], removals: [0, 0] }
  for (const rows of Object.values(diffs)) {
    for (const row of rows) {
      const group = rowGroup(row)
      if (!group || (group === 'roles' && row.category === 'missing')) continue
      totals[group][1] += 1
      if (row.include || row.markDelete) totals[group][0] += 1
    }
  }
  return totals
}
