// Turns the selected diff rows into Baserow writes: the action list, the
// no-write prediction, the batched run itself, and the undo/report exports.

import { fetchAllRows, isLinkRowField, writeRows } from './baserow'
import { coerceForWrite, formatFieldValue, norm } from './diff'
import { resolveLinks } from './linkResolve'
import {
  TABLE_LABELS,
  TABLE_ORDER,
  assignmentDisplay,
  enabledTableKeys,
  makeBaserowKeyOf,
  personNames,
  rowTitle,
} from './sync'

// A create sends every mapped value. An update sends only what the review
// showed as changed — so an assignment linked to several Units in Baserow
// keeps them all when, say, only its expiration date moves.
function buildPayload(row, fields) {
  const payload = {}
  for (const [fid, val] of Object.entries(row.item.values)) {
    if (row.category === 'changed' && !(fid in row.changes)) continue
    const field = fields.find((f) => String(f.id) === fid)
    if (!field) continue
    const value = isLinkRowField(field) ? val : coerceForWrite(field, val)
    // `undefined` => leave the field untouched (e.g. a select value that
    // matches no option), so a write never blanks it.
    if (value !== undefined) payload[fid] = value
  }
  return payload
}

// The ordered list of selected actions. `dependsOn` (an index into the list)
// marks the "remove old" half of a role change: it must not run unless the
// replacement was actually created.
export function collectActions(plan, diffs) {
  const names = personNames(plan, diffs)
  const actions = []

  for (const tableKey of enabledTableKeys(plan)) {
    const t = plan.tables[tableKey]
    const rows = diffs[tableKey] || []
    const byKey = new Map(rows.filter((r) => r.category === 'missing').map((r) => [r.key, r]))
    const pairedDeletes = new Set()

    const add = (type, row, text, extra) => {
      const email = tableKey === 'assignments' || tableKey === 'contacts' ? row.key.split('|')[0] : ''
      const person = email ? names.get(email) || email : ''
      actions.push({
        type,
        tableKey,
        tableId: t.tableId,
        row,
        person,
        label: tableKey === 'assignments' ? `${person}: ${text}` : `${TABLE_LABELS[tableKey]}: ${text}`,
        payload: type === 'delete' ? null : buildPayload(row, t.fields),
        ...extra,
      })
    }

    for (const row of rows) {
      if (row.category === 'new' && row.include) {
        const old = row.pairedWith && byKey.get(row.pairedWith)
        if (old && old.markDelete) {
          const to = assignmentDisplay(t, row)
          const story = `${assignmentDisplay(t, old).position} → ${to.position} · ${to.unit}`
          pairedDeletes.add(old)
          add('create', row, `${story} (add new role)`)
          add('delete', old, `${story} (remove old role)`, { dependsOn: actions.length - 1 })
        } else add('create', row, `add ${rowTitle(tableKey, t, row)}`)
      } else if (row.category === 'changed' && row.include) {
        add('update', row, `update ${rowTitle(tableKey, t, row)}`)
      }
    }
    for (const row of rows) {
      if (row.category === 'missing' && row.markDelete && !pairedDeletes.has(row)) {
        add('delete', row, `remove ${rowTitle(tableKey, t, row)}`)
      }
    }
  }
  return actions
}

// Predicts each action's outcome WITHOUT writing, using only the diffs: which
// linked rows already exist, or will be created earlier in this same run.
export function previewCommit(plan, diffs) {
  const known = (tableKey) => {
    if (!plan.tables[tableKey]?.enabled || !diffs[tableKey]) return null // not synced: can't tell
    return new Set(
      diffs[tableKey].filter((r) => r.baserowRow || r.include).map((r) => (tableKey === 'contacts' ? r.key.split('|')[0] : r.key)),
    )
  }
  const sets = { contact: known('contacts'), unit: known('units'), position: known('positions') }
  const auto = plan.tables.assignments?.autoCreate || {}

  return collectActions(plan, diffs).map((action) => {
    const notes = []
    let status = 'ok'
    if (action.tableKey === 'assignments' && action.type === 'create') {
      const e = action.row.item.entity
      const refs = { contact: e.email, unit: e.unitName, position: e.positionName }
      for (const [kind, name] of Object.entries(refs)) {
        if (!norm(name) || !sets[kind] || sets[kind].has(norm(name))) continue
        if (kind === 'contact' ? auto.contact === true : auto[kind] !== false) {
          notes.push(`${kind} "${name}" will be auto-created`)
        } else {
          notes.push(`${kind} "${name}" not found — row will fail`)
          status = 'fail'
        }
      }
    }
    return { action, status, notes }
  })
}

// Runs `indices` of `actions` (default: all). Creates and updates go first in
// dependency order (Contacts / Units / Positions, then Assignments, whose
// links bind to rows just written); deletes go last in reverse, so nothing is
// removed while something may still refer to it.
//
// `results` holds earlier outcomes when retrying. `onProgress` receives
// `{ [index]: { status, error, id, uncertain } }` patches, one per batch.
export async function runActions({ token, plan, actions, indices, results = {}, mergeByEmail = true, onProgress }) {
  const state = { ...results }
  const emit = (patch) => {
    Object.assign(state, patch)
    onProgress?.(patch)
  }
  let todo = indices || actions.map((_, i) => i)
  const pick = (tableKey, type) => todo.filter((i) => actions[i].tableKey === tableKey && actions[i].type === type)
  const patchFor = (idxs, make) => Object.fromEntries(idxs.map((i, k) => [i, make(i, k)]))

  const write = async (tableKey, type, idxs, itemFor) => {
    await writeRows(token, plan.tables[tableKey].tableId, type, idxs.map(itemFor), (start, end, chunk) => {
      const slice = idxs.slice(start, end)
      emit(
        patchFor(slice, (_, k) => {
          if (!chunk) return { status: 'running' }
          const r = chunk[k]
          return r.ok
            ? { status: 'success', id: r.id }
            : { status: 'error', error: r.error, uncertain: r.uncertain }
        }),
      )
    })
  }

  // A failure outside the row writes (reading a table, say) fails just the
  // rows that needed it, so the run always finishes and can be retried.
  const guarded = async (idxs, fn) => {
    try {
      await fn()
    } catch (err) {
      emit(
        patchFor(idxs, (i) =>
          state[i]?.status === 'success' ? state[i] : { ...results[i], status: 'error', error: err.message },
        ),
      )
      todo = todo.filter((i) => !idxs.includes(i))
    }
  }

  // Retrying creates whose first attempt got no answer: look before writing.
  for (const tableKey of TABLE_ORDER) {
    const unsure = pick(tableKey, 'create').filter((i) => results[i]?.uncertain)
    if (!unsure.length) continue
    await guarded(unsure, async () => {
      const t = plan.tables[tableKey]
      const keyOf = makeBaserowKeyOf(tableKey, t.slots, { mergeByEmail })
      const existing = new Map((await fetchAllRows(token, t.tableId)).map((r) => [keyOf(r), r.id]))
      const landed = unsure.filter((i) => existing.has(actions[i].row.key))
      emit(patchFor(landed, (i) => ({ status: 'success', id: existing.get(actions[i].row.key) })))
      todo = todo.filter((i) => !landed.includes(i))
    })
  }

  for (const tableKey of TABLE_ORDER) {
    const updates = pick(tableKey, 'update')
    await write(tableKey, 'update', updates, (i) => ({ id: actions[i].row.baserowRow.id, values: actions[i].payload }))

    let creates = pick(tableKey, 'create')
    if (!creates.length) continue
    if (tableKey !== 'assignments') {
      await write(tableKey, 'create', creates, (i) => actions[i].payload)
      continue
    }
    await guarded(creates, async () => {
      const { slots, fields, autoCreate = {} } = plan.tables.assignments
      const resolved = await resolveLinks(token, fields, creates.map((i) => actions[i].payload), {
        [slots.unit]: autoCreate.unit !== false,
        [slots.position]: autoCreate.position !== false,
        [slots.contact]: autoCreate.contact === true,
      })
      const byIndex = new Map(creates.map((i, k) => [i, resolved[k]]))
      const bad = creates.filter((i) => byIndex.get(i).error)
      emit(patchFor(bad, (i) => ({ status: 'error', error: byIndex.get(i).error })))
      creates = creates.filter((i) => !byIndex.get(i).error)
      await write(tableKey, 'create', creates, (i) => byIndex.get(i).payload)
    })
  }

  for (const tableKey of [...TABLE_ORDER].reverse()) {
    const deletes = pick(tableKey, 'delete')
    const blocked = deletes.filter((i) => {
      const dep = actions[i].dependsOn
      return dep !== undefined && state[dep]?.status !== 'success'
    })
    emit(patchFor(blocked, () => ({ status: 'error', error: 'Kept: the new role was not added, so the old one was left in place.' })))
    await write(tableKey, 'delete', deletes.filter((i) => !blocked.includes(i)), (i) => actions[i].row.baserowRow.id)
  }
  return state
}

function cellText(field, raw) {
  const text = formatFieldValue(field, raw)
  if (text) return text
  return raw && typeof raw === 'object' && Object.keys(raw).length ? JSON.stringify(raw) : ''
}

// What the run is about to overwrite: the old value of every changed field and
// every value on rows being deleted. A reference for putting things back.
export function undoTable(plan, actions) {
  const out = [['action', 'table', 'row_id', 'person', 'field', 'old_value', 'new_value']]
  for (const a of actions) {
    if (a.type === 'create') continue
    for (const field of plan.tables[a.tableKey].fields) {
      const fid = String(field.id)
      if (a.type === 'update' && !(fid in a.payload)) continue
      const old = cellText(field, a.row.baserowRow[`field_${fid}`])
      if (a.type === 'delete' && !old) continue
      const next = a.type === 'update' ? a.row.changes[fid].newValue : ''
      out.push([a.type, TABLE_LABELS[a.tableKey], a.row.baserowRow.id, a.person, field.name, old, next])
    }
  }
  return out
}

export function reportTable(preview, results) {
  const started = Object.keys(results).length > 0
  return [
    ['#', 'table', 'action', 'person', 'details', 'key', 'predicted', 'predicted_notes', 'status', 'error', 'row_id'],
    ...preview.map(({ action, status, notes }, i) => {
      const r = results[i] || {}
      return [
        i + 1, TABLE_LABELS[action.tableKey], action.type, action.person, action.label, action.row.key,
        status, notes.join('; '), r.status || (started ? 'not run' : ''), r.error || '', r.id || '',
      ]
    }),
  ]
}

export function toCsv(rows) {
  const esc = (v) => {
    const s = v === null || v === undefined ? '' : String(v)
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return rows.map((r) => r.map(esc).join(',')).join('\n')
}
